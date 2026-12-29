#!/usr/bin/env python3
"""The Python worker of the Qwen3-TTS voice of the Slime.

It speaks one JSON object per line on its standard streams: a request comes on stdin, its
answer goes to stdout, and every notice does too. An answer is
{"id", "ok": true, "result"} or {"id", "ok": false, "error": {"code", "message"}}; a notice
is {"event": "ready"|"log", ...}. Everything the libraries print goes to stderr, so the
protocol line of stdout stays clean.

The models come from the cache of Hugging Face and are never downloaded here. Two of them
are known: "custom" reads with one of its preset speakers and an optional instruction of
style, "design" creates a voice from the instruction taken as its description. One synthesis
writes one WAV file, mono, signed 16 bits, 24 000 Hz, at the path the request gives.

Start: python3 qwen_worker.py   (no argument; it answers until stdin closes or "quit").
"""
from __future__ import annotations

import io
import json
import os
import sys
import time
import traceback
import wave

# The protocol is a copy of the standard output made before the standard output itself is
# sent to stderr: whatever a library prints lands on stderr, never between two answers.
# Both streams speak UTF-8 whatever the locale of the host is.
_protocol = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr
sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8")

MAX_TEXT_CHARS = 2_000
MAX_INSTRUCT_CHARS = 2_000
MAX_RESIDENT_MODELS = 1
# The model of the request, mapped to its repository on the cache of Hugging Face.
MODELS = {
  "custom": "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit",
  "design": "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit",
}
# The primary subtag of a BCP 47 tag mapped to the language the model names.
LANGUAGES = {
  "zh": "chinese",
  "en": "english",
  "de": "german",
  "it": "italian",
  "pt": "portuguese",
  "es": "spanish",
  "ja": "japanese",
  "ko": "korean",
  "fr": "french",
  "ru": "russian",
}

_models = {}
_cancelled = set()
_loaded_module = None
numpy = None
mlx_core = None


class WorkerError(Exception):
  """A request that cannot be answered: one code and one line, never a stack."""

  def __init__(self, code, message):
    super().__init__(message)
    self.code = code


def emit(payload):
  _protocol.write(json.dumps(payload, ensure_ascii=False) + "\n")


def answer(request_id, result=None, error=None):
  if error is not None:
    emit({"id": request_id, "ok": False, "error": {"code": error[0], "message": error[1][:500]}})
  else:
    emit({"id": request_id, "ok": True, "result": result})


def log(level, message):
  emit({"event": "log", "level": level, "message": str(message)[:500]})


def text_param(params, name, required=True, max_chars=MAX_TEXT_CHARS):
  value = params.get(name)
  if value is None or value == "":
    if required:
      raise WorkerError("bad_request", "%s is required" % name)
    return None
  if not isinstance(value, str):
    raise WorkerError("bad_request", "%s must be text" % name)
  value = value.strip()
  if not value:
    if required:
      raise WorkerError("bad_request", "%s is required" % name)
    return None
  if len(value) > max_chars:
    raise WorkerError("bad_request", "%s is longer than %d characters" % (name, max_chars))
  return value


def speed_param(params):
  value = params.get("speed", 1.0)
  if isinstance(value, bool) or not isinstance(value, (int, float)):
    raise WorkerError("bad_request", "speed must be a number")
  return min(5.0, max(0.25, float(value)))


def language_param(params):
  tag = text_param(params, "language", required=False, max_chars=35)
  if not tag:
    return "auto"
  primary = tag.replace("-", "_").split("_")[0].lower()
  return LANGUAGES.get(primary, "auto")


def ensure_imports():
  """The packages of the engine, imported once. Nothing is installed here."""
  global _loaded_module, numpy, mlx_core
  if _loaded_module is not None:
    return
  try:
    import mlx.core as mlx_core_module
    import numpy as numpy_module
    from mlx_audio.tts.utils import load_model as mlx_load_model
  except Exception as err:
    raise WorkerError(
      "import_failed",
      "a package of the engine is missing: %s: %s" % (type(err).__name__, err),
    )
  mlx_core = mlx_core_module
  numpy = numpy_module
  _loaded_module = mlx_load_model


def versions():
  """The versions of the interpreter and of the engine. Any failure answers as an error."""
  try:
    import platform
    import importlib.metadata

    known = {}
    for name in ("mlx-audio", "mlx"):
      try:
        known[name] = importlib.metadata.version(name)
      except importlib.metadata.PackageNotFoundError:
        known[name] = None
    return {
      "python": platform.python_version(),
      "mlx_audio": known["mlx-audio"],
      "mlx": known["mlx"],
    }
  except Exception as err:
    raise WorkerError(
      "versions_failed",
      "the versions of the worker could not be read (%s: %s)" % (type(err).__name__, err),
    )


def model_path(key):
  """The folder of the model on the disk. Nothing is downloaded: the cache must hold it."""
  repository = MODELS[key]
  try:
    from huggingface_hub import snapshot_download
  except Exception as err:
    raise WorkerError("import_failed", "huggingface_hub could not be imported: %s" % err)
  try:
    return snapshot_download(repository, local_files_only=True)
  except Exception as err:
    # The detail goes to the standard error, for the one who reads the logs; the answer on
    # the protocol stays one fixed sentence.
    print(
      "the model %s is not in the cache of Hugging Face (%s: %s)"
      % (repository, type(err).__name__, err),
      file=sys.stderr,
    )
    raise WorkerError(
      "model_missing",
      "the model of the Qwen voice is not in the cache of this machine",
    )


def load_model(key):
  """The model, from memory or from the cache; the oldest leaves when one too many is in."""
  hit = _models.get(key)
  if hit is not None:
    hit["lastUsed"] = time.time()
    return hit["model"]
  ensure_imports()
  path = model_path(key)
  started = time.perf_counter()
  model = _loaded_module(path)
  _models[key] = {"model": model, "lastUsed": time.time()}
  log("info", "model %s loaded in %d ms" % (key, round((time.perf_counter() - started) * 1000)))
  while len(_models) > MAX_RESIDENT_MODELS:
    oldest = min(_models, key=lambda name: _models[name]["lastUsed"])
    if oldest == key:
      break
    del _models[oldest]
    mlx_core.clear_cache()
    log("info", "model %s left memory" % oldest)
  return _models[key]["model"]


def unload(key=None):
  if key is None:
    _models.clear()
  elif key in _models:
    del _models[key]
  else:
    return
  if mlx_core is not None:
    mlx_core.clear_cache()


def write_wav(path, audio, sample_rate):
  """One WAV, mono, signed 16 bits. Returns the number of samples written."""
  samples = numpy.clip(numpy.asarray(audio, dtype=numpy.float32).reshape(-1), -1.0, 1.0)
  pcm = (samples * 32767.0).astype(numpy.int16)
  with wave.open(path, "wb") as out:
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(int(sample_rate))
    out.writeframes(pcm.tobytes())
  return int(samples.shape[0])


def synthesize(params, request_id):
  key = text_param(params, "model", max_chars=16)
  if key not in MODELS:
    raise WorkerError("unknown_model", "unknown model %r" % key)
  text = text_param(params, "text")
  out_path = text_param(params, "outPath", max_chars=4_096)
  if not os.path.isabs(out_path):
    raise WorkerError("bad_request", "outPath must be absolute")
  speed = speed_param(params)
  language = language_param(params)
  instruct = text_param(params, "instruct", required=False, max_chars=MAX_INSTRUCT_CHARS)
  speaker = None
  if key == "custom":
    speaker = text_param(params, "speaker", required=False, max_chars=64)
    if not speaker and not instruct:
      raise WorkerError("bad_request", "a preset speaker or an instruction of style is required")
  model = load_model(key)
  if speaker is not None:
    known = [name.lower() for name in model.get_supported_speakers()]
    if speaker.lower() not in known:
      raise WorkerError(
        "unknown_speaker",
        "unknown speaker %r; the model knows %s" % (speaker, ", ".join(model.get_supported_speakers())),
      )
  started = time.perf_counter()
  generate_kwargs = {
    "text": text,
    "speed": speed,
    "lang_code": language,
    "instruct": instruct,
    "verbose": False,
  }
  if key == "custom":
    generate_kwargs["voice"] = speaker
  pieces = []
  sample_rate = None
  for result in model.generate(**generate_kwargs):
    audio = result.audio
    if audio is None or audio.size == 0:
      continue
    pieces.append(numpy.asarray(audio, dtype=numpy.float32).reshape(-1))
    sample_rate = int(result.sample_rate)
  if not pieces:
    raise WorkerError("no_audio", "the model produced no audio")
  elapsed_ms = round((time.perf_counter() - started) * 1000)
  samples = write_wav(out_path, numpy.concatenate(pieces), sample_rate)
  return {
    "samples": samples,
    "sampleRate": sample_rate,
    "outPath": out_path,
    "elapsedMs": elapsed_ms,
  }


def handle(request):
  request_id = request.get("id")
  if request_id is None:
    raise WorkerError("bad_request", "a request carries an id")
  if isinstance(request_id, str) and request_id in _cancelled:
    # The daemon dropped the request while the worker was busy: when its turn comes, it is
    # skipped instead of synthesized.
    _cancelled.discard(request_id)
    raise WorkerError("cancelled", "the request was cancelled before it started")
  op = request.get("op")
  if op == "ping":
    return request_id, {"pong": True, "resident": sorted(_models.keys())}
  if op == "synthesize":
    return request_id, synthesize(request, request_id)
  if op == "unload":
    unload(request.get("model"))
    return request_id, {"resident": sorted(_models.keys())}
  if op == "cancel":
    target = request.get("target")
    if isinstance(target, str) and target:
      _cancelled.add(target)
    return request_id, {"cancelled": target if isinstance(target, str) else None}
  if op == "quit":
    answer(request_id, {"bye": True})
    raise _Quit()
  raise WorkerError("bad_request", "unknown op %r" % op)


class _Quit(Exception):
  pass


def main():
  try:
    versions_ = versions()
  except WorkerError as err:
    # The environment is broken: say so before anything waits for the hello.
    emit({"event": "error", "code": err.code, "message": str(err)[:500]})
    return 3
  emit({"event": "ready", "versions": versions_})
  while True:
    line = sys.stdin.readline()
    if not line:
      break
    line = line.strip()
    if not line:
      continue
    try:
      request = json.loads(line)
    except ValueError as err:
      emit({"id": None, "ok": False, "error": {"code": "bad_request", "message": "not JSON: %s" % err}})
      continue
    if not isinstance(request, dict):
      emit({"id": None, "ok": False, "error": {"code": "bad_request", "message": "a request is an object"}})
      continue
    try:
      request_id, result = handle(request)
      answer(request_id, result=result)
    except _Quit:
      return 0
    except WorkerError as err:
      answer(request.get("id"), error=(err.code, str(err)))
    except Exception as err:
      log("error", "".join(traceback.format_exception_only(type(err), err)).strip())
      answer(request.get("id"), error=("internal_error", "%s: %s" % (type(err).__name__, err)))
  return 0


if __name__ == "__main__":
  sys.exit(main())
