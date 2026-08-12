import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { parseScenario, ScenarioParseError, type Scenario } from "./scenarioSchema.js";

/**
 * Scenario discovery and loading. Targets are resolved the way a person
 * would expect: an existing path wins, then the `visible` / `hidden`
 * keywords, then a scenario id looked up in the search directories.
 */

export interface LoadedScenario {
  scenario: Scenario;
  /** Path of the YAML file this scenario came from. */
  file: string;
}

const YAML_EXTENSIONS = new Set([".yaml", ".yml"]);

export async function loadScenarioFile(file: string): Promise<LoadedScenario> {
  const text = await readFile(file, "utf8");
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new ScenarioParseError(file, `  YAML syntax error: ${(err as Error).message}`);
  }
  const scenario = parseScenario(raw, file);

  // The id is how every other surface (CLI target, report, evidence
  // directory) names a scenario, so a file whose stem disagrees with its
  // id would make `gauntlet run <id>` and `ls scenarios/` tell different
  // stories.
  const stem = basename(file, extname(file));
  if (scenario.id !== stem) {
    throw new ScenarioParseError(file, `  id: "${scenario.id}" must match the filename stem "${stem}"`);
  }
  return { scenario, file };
}

async function loadScenarioDir(dir: string): Promise<LoadedScenario[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && YAML_EXTENSIONS.has(extname(entry.name)))
    .map((entry) => join(dir, entry.name))
    .sort();
  return Promise.all(files.map(loadScenarioFile));
}

async function pathKind(path: string): Promise<"file" | "dir" | "missing"> {
  try {
    const stats = await stat(path);
    return stats.isDirectory() ? "dir" : "file";
  } catch {
    return "missing";
  }
}

export async function loadFromDirs(dirs: string[]): Promise<LoadedScenario[]> {
  const loaded: LoadedScenario[] = [];
  for (const dir of dirs) {
    const kind = await pathKind(dir);
    if (kind === "missing") {
      throw new Error(`scenario directory not found: ${resolve(dir)}`);
    }
    loaded.push(...(kind === "dir" ? await loadScenarioDir(dir) : [await loadScenarioFile(dir)]));
  }
  return loaded.sort((a, b) => a.scenario.id.localeCompare(b.scenario.id));
}

export class TargetNotFoundError extends Error {
  constructor(target: string, dirs: string[], available: string[]) {
    super(
      `no scenario matched target "${target}" in ${dirs.join(", ")}` +
        (available.length > 0 ? ` (available: ${available.join(", ")})` : ""),
    );
    this.name = "TargetNotFoundError";
  }
}

/**
 * Resolves a CLI target to the scenarios it names:
 *   - an existing file or directory path -> exactly those scenarios
 *   - `visible` / `hidden` -> every scenario in the search dirs with the
 *     matching `visible` flag
 *   - anything else -> the scenario whose `id` equals it
 */
export async function resolveTarget(target: string, dirs: string[]): Promise<LoadedScenario[]> {
  const kind = await pathKind(target);
  if (kind !== "missing") {
    const loaded = await loadFromDirs([target]);
    // A path that holds no scenarios is a mistake, not an empty pass:
    // reporting 0/0 PASS for a typo'd directory would green-light a run
    // that graded nothing.
    if (loaded.length === 0) {
      throw new TargetNotFoundError(target, [target], []);
    }
    return loaded;
  }

  const all = await loadFromDirs(dirs);
  if (target === "visible" || target === "hidden") {
    const want = target === "visible";
    const selected = all.filter((entry) => entry.scenario.visible === want);
    if (selected.length === 0) {
      throw new TargetNotFoundError(target, dirs, all.map((entry) => entry.scenario.id));
    }
    return selected;
  }

  const byId = all.filter((entry) => entry.scenario.id === target);
  if (byId.length === 0) {
    throw new TargetNotFoundError(target, dirs, all.map((entry) => entry.scenario.id));
  }
  return byId;
}
