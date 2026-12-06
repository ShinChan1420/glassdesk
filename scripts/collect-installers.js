// electron-builder afterAllArtifactBuild hook: copies the finished installers (.dmg, .exe, .AppImage) into
// installers/ at the repository root, replacing older ones of the same kind. Everything else electron-builder
// makes (unpacked apps, debug files) stays in dist/.
const fs = require('fs');
const path = require('path');

const INSTALLER = /\.(dmg|exe|AppImage)$/;
const FOLDER = path.join(__dirname, '..', 'installers');

module.exports = async function collectInstallers({ artifactPaths }) {
  const built = artifactPaths.filter((file) => INSTALLER.test(file));
  if (!built.length) return [];
  fs.mkdirSync(FOLDER, { recursive: true });
  const kinds = new Set(built.map((file) => path.extname(file)));
  for (const name of fs.readdirSync(FOLDER)) {
    if (kinds.has(path.extname(name))) fs.rmSync(path.join(FOLDER, name));
  }
  for (const file of built) {
    fs.copyFileSync(file, path.join(FOLDER, path.basename(file)));
    console.log(`  • installer  ${path.relative(process.cwd(), path.join(FOLDER, path.basename(file)))}`);
  }
  return [];
};
