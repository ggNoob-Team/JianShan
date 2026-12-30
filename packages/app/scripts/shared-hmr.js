// The shared gateway registers Metro's entry point itself. Subscribe to updates only:
// Expo's normal web setup also forwards client logs and exceptions to the code host.
import MetroHMRClient from "@expo/metro/metro-runtime/modules/HMRClient";

function report(status) {
  window.__QDL_DEV_HOT_STATUS__ = status;
  window.dispatchEvent(new Event("qdl-dev-hot"));
}
report("connecting");
const client = new MetroHMRClient(`wss://${window.location.host}/hot`);
client.on("bundle-registered", () => report("connected"));
client.on("connection-error", () => report("disconnected"));
client.on("close", () => report("disconnected"));
client.enable();
