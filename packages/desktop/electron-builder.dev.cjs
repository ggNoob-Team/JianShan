const fs = require("node:fs");
const path = require("node:path");
const { load } = require("js-yaml");
const base = load(fs.readFileSync(path.join(__dirname, "electron-builder.yml"), "utf8"));
const productName = "QianDaoLake Dev";
module.exports = {
  ...base,
  appId: "sh.paseo.desktop.dev",
  productName,
  executableName: productName,
  extraMetadata: { productName },
  protocols: [],
  publish: null,
  directories: { output: "release-dev" },
  mac: { ...base.mac, artifactName: "QianDaoLake-Dev-${version}-${arch}.${ext}", target: ["dmg"] },
};
