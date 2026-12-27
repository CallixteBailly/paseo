import {
  PROJECT_SETTINGS_LIMITS,
  type ProjectSkillScope,
} from "@getpaseo/protocol/projects/settings-schema";
import type { ProjectInspectionSkill } from "./project-skills.js";

/**
 * The skill scope a folder gives: the frameworks its `package.json` names, and the skills its
 * folders declare whose name begins with one of them. Pure: the caller reads the manifest and the
 * skills. A scope deduced here is never kept on the project: the owner's hand decides that.
 */

/** A framework a package.json can name, and the dependency words that name it. */
interface FrameworkRule {
  /** The name the scope and the inspection write. */
  name: string;
  /** The dependency names, whole or by prefix, that name the framework. */
  dependencies: readonly string[];
  /** The dependency prefixes that name it. */
  prefixes: readonly string[];
  /** Only from this major of its own package. */
  fromMajor?: number;
}

const RULES: readonly FrameworkRule[] = [
  { name: "react", dependencies: ["react"], prefixes: [] },
  { name: "next", dependencies: ["next"], prefixes: [] },
  { name: "remix", dependencies: ["remix"], prefixes: ["@remix-run/"] },
  { name: "preact", dependencies: ["preact"], prefixes: [] },
  { name: "react-native", dependencies: ["react-native"], prefixes: [] },
  { name: "expo", dependencies: ["expo"], prefixes: [] },
  { name: "prisma", dependencies: ["prisma", "@prisma/client"], prefixes: [], fromMajor: 7 },
];

function majorOf(version: string): number | null {
  const first = version.replace(/^[^\d]*/, "").match(/^\d+/);
  return first ? Number(first[0]) : null;
}

function namesFramework(
  dependency: string,
  version: string | undefined,
  rule: FrameworkRule,
): boolean {
  const whole = rule.dependencies.includes(dependency);
  const byPrefix = rule.prefixes.some((prefix) => dependency.startsWith(prefix));
  if (!whole && !byPrefix) return false;
  if (rule.fromMajor === undefined) return true;
  return version !== undefined && (majorOf(version) ?? 0) >= rule.fromMajor;
}

/**
 * The frameworks a manifest names, in the order the table keeps them. React and its friends, Expo
 * and React Native, and Prisma from its seventh major.
 */
export function frameworksOfPackageJson(packageJson: unknown): string[] {
  if (!packageJson || typeof packageJson !== "object" || Array.isArray(packageJson)) return [];
  const manifest = packageJson as Record<string, unknown>;
  const dependencies = new Map<string, string>();
  for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
    const given = manifest[section];
    if (!given || typeof given !== "object" || Array.isArray(given)) continue;
    for (const [name, version] of Object.entries(given as Record<string, unknown>)) {
      if (!dependencies.has(name) && typeof version === "string") dependencies.set(name, version);
    }
  }
  const named: string[] = [];
  for (const rule of RULES) {
    const namesIt = Array.from(dependencies).some(([name, version]) =>
      namesFramework(name, version, rule),
    );
    if (namesIt) named.push(rule.name);
  }
  return named;
}

/** The folders the skills of a project and of its user are read from, in that order. */
export const PROJECT_SKILL_FOLDERS = [
  ".agents/skills",
  ".claude/skills",
  "~/.agents/skills",
] as const;

/**
 * The scope the frameworks give: the skills whose name begins with one of them, and the folders
 * that hold at least one of those skills. No framework names nothing: an empty scope, which means
 * every skill.
 */
export function scopeFromFrameworks(
  frameworks: readonly string[],
  skills: readonly ProjectInspectionSkill[],
): ProjectSkillScope {
  const kept = skills.filter((skill) =>
    frameworks.some((framework) => skill.name.startsWith(framework)),
  );
  const sources = PROJECT_SKILL_FOLDERS.filter((folder) =>
    kept.some((skill) => skill.folder === folder),
  );
  return {
    sources,
    skills: kept.map((skill) => skill.name).slice(0, PROJECT_SETTINGS_LIMITS.skillsMax),
    excluded: [],
    notes: [],
    setBy: "folder",
  };
}
