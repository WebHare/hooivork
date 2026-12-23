/* electron-builder's afterPack hook (see electron-builder.yml): copies what the packaged app runs, the npm package
   with its production dependencies for this architecture (scripts/stage-app.sh), into Resources/hooivork. Runs
   before the app is signed, so its executables (eg. Claude Code) are signed with it. */

const { execFileSync } = require("node:child_process");
const { existsSync, writeFileSync } = require("node:fs");
const path = require("node:path");

/** electron-builder's Arch enum: the names stage-app.sh uses */
const archNames = { 1: "x64", 3: "arm64" };

exports.default = async function afterPack(context) {
  const arch = archNames[context.arch];
  if (!arch)
    throw new Error(`Unsupported architecture ${context.arch}`);
  const staged = path.join(__dirname, "build", `hooivork-${arch}`);
  if (!existsSync(path.join(staged, "node_modules")))
    throw new Error(`${staged} isn't staged: run scripts/stage-app.sh ${arch} first`);
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const target = path.join(app, "Contents", "Resources", "hooivork");
  //cp -R keeps symlinks and the executable bits
  execFileSync("rm", ["-rf", target]);
  execFileSync("cp", ["-R", staged, target]);

  /* Where the app looks for updates. electron-builder only adds it for the dmg and zip, not for a build of just the
     app (scripts/install-app.ts), which couldn't update itself then */
  const updateConfig = path.join(app, "Contents", "Resources", "app-update.yml");
  if (!existsSync(updateConfig)) {
    const { owner, repo } = context.packager.config.publish;
    writeFileSync(updateConfig, `owner: ${owner}\nrepo: ${repo}\nprovider: github\nupdaterCacheDirName: hooivork-electron-updater\n`);
  }
};
