import { createRequire } from "node:module";

interface PackageJson {
  name: string;
  version: string;
  homepage?: string;
}

// The path resolves to the package root from both src/ and dist/.
const packageJson = createRequire(import.meta.url)(
  "../package.json",
) as PackageJson;

export const PACKAGE_NAME = packageJson.name;
export const PACKAGE_VERSION = packageJson.version;
const projectUrl = packageJson.homepage?.split("#", 1)[0];
export const USER_AGENT = `${packageJson.name}/${packageJson.version}${
  projectUrl === undefined ? "" : ` (+${projectUrl})`
}`;
