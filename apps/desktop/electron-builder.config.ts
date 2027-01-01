import { execFileSync } from "node:child_process";
import path from "node:path";

import type { AfterPackContext, Configuration } from "electron-builder";

function isPublishRequested(argv: string[]): boolean {
  const publishFlagIndex = argv.findIndex(
    (arg) => arg === "--publish" || arg === "-p"
  );
  if (publishFlagIndex === -1) {
    return false;
  }

  const publishMode = argv[publishFlagIndex + 1];
  return publishMode !== undefined && publishMode !== "never";
}

function getGitHubPublishConfig(
  argv: string[]
): Exclude<Configuration["publish"], null> | undefined {
  const owner = process.env["GH_RELEASE_OWNER"];
  const repo = process.env["GH_RELEASE_REPO"];
  const token = process.env["GH_TOKEN"];

  if (isPublishRequested(argv)) {
    const missing = [
      owner ? null : "GH_RELEASE_OWNER",
      repo ? null : "GH_RELEASE_REPO",
      token ? null : "GH_TOKEN",
    ].filter((value): value is string => value !== null);

    if (missing.length > 0) {
      throw new Error(
        `GitHub release publishing requires ${missing.join(", ")} to be set.`
      );
    }
  }

  if (owner && repo) {
    return [
      {
        owner,
        provider: "github",
        releaseType: "draft",
        repo,
      },
    ];
  }

  return undefined;
}

/** Stops the build before packaging or upload if the Mac signature is broken. */
function verifyMacSignature({
  appOutDir,
  electronPlatformName,
  packager,
}: AfterPackContext): void {
  if (electronPlatformName !== "darwin") {
    return;
  }

  const appPath = path.join(
    appOutDir,
    `${packager.appInfo.productFilename}.app`
  );
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], {
    stdio: "inherit",
  });
}

const publish = getGitHubPublishConfig(process.argv);

const config: Configuration = {
  // Runs even when electron-builder skips signing the Mac app.
  afterSign: verifyMacSignature,
  appId: "com.zucchini.habittracker",
  asarUnpack: [
    "node_modules/macos-notification-state/build/Release/*.node",
    "node_modules/windows-notification-state/build/Release/*.node",
  ],
  directories: {
    output: "release",
  },
  files: [
    "build/icon.png",
    "dist/**",
    "dist-electron/**",
    "drizzle/**",
    "package.json",
    "!dist-electron/**/*.map",
  ],
  icon: "build/icon.png",
  mac: {
    icon: "build/icon.icns",
    // Ad-hoc sign: macOS reports a downloaded app with no signature as damaged.
    identity: "-",
    target: ["dmg", "zip"],
  },
  productName: "Zucchini",
  ...(publish ? { publish } : {}),
  win: {
    icon: "build/icon.ico",
    target: ["nsis"],
  },
};

export default config;
