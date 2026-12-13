/**
 * Zhoutero - Zotero 10 Bootstrap Plugin
 * Based on Zotero's official Make It Red example and zotero-plugin-template.
 */

var chromeHandle;
var Zhutero;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  // Register chrome content mapping (Zotero 10)
  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zhoutero", rootURI + "content/"],
  ]);

  // Load modules
  Services.scriptloader.loadSubScript(rootURI + "src/llm.js");
  Services.scriptloader.loadSubScript(rootURI + "src/framework.js");
  Services.scriptloader.loadSubScript(rootURI + "src/outline.js");
  Services.scriptloader.loadSubScript(rootURI + "src/pdf.js");
  Services.scriptloader.loadSubScript(rootURI + "src/sidebar.js");
  Services.scriptloader.loadSubScript(rootURI + "src/annotationLinks.js");
  Services.scriptloader.loadSubScript(rootURI + "src/noteStorage.js");
  Services.scriptloader.loadSubScript(rootURI + "src/readingSpec.js");
  Services.scriptloader.loadSubScript(rootURI + "src/codexOutline.js");
  Services.scriptloader.loadSubScript(rootURI + "src/codex.js");
  Services.scriptloader.loadSubScript(rootURI + "content/zhutero.js");

  Zhutero = new ZhuteroPlugin();
  await Zhutero.init({ id, version, rootURI });
}

async function onMainWindowLoad({ window }, reason) {}

async function onMainWindowUnload({ window }, reason) {}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  Zhutero?.stopCodex();
  if (reason === APP_SHUTDOWN) {
    return;
  }

  Zhutero?.destroy();
  Zhutero = undefined;

  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function uninstall(data, reason) {}
