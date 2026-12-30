const fs = require("node:fs");
const path = require("node:path");
const { load } = require("js-yaml");

const base = load(fs.readFileSync(path.join(__dirname, "electron-builder.yml"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
const productName = "QianDaoLake Dev";
const rawTag = process.env.QDL_DEV_BUILD_TAG?.trim();
if (rawTag && !/^[A-Za-z]{2,5}\d{2,6}$/.test(rawTag)) {
  throw new Error(`Invalid QDL_DEV_BUILD_TAG: ${rawTag}`);
}
const version = rawTag ? `${pkg.version}-${rawTag.toUpperCase()}` : pkg.version;
const hasAppleCert = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

module.exports = {
  ...base,
  appId: "sh.paseo.desktop.dev",
  productName,
  executableName: productName,
  extraMetadata: { productName, version },
  protocols: [],
  publish: null,
  directories: { output: "release-dev" },
  mac: {
    ...base.mac,
    notarize: false,
    ...(hasAppleCert ? {} : { identity: "-" }),
    entitlements: "build/entitlements.mac.dev.plist",
    entitlementsInherit: "build/entitlements.mac.dev.inherit.plist",
    artifactName: "QianDaoLake-Dev-${version}-${arch}.${ext}",
    target: ["dmg"],
  },
};
