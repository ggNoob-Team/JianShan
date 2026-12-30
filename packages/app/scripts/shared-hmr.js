// Expo's default web setup also forwards console output and exception details
// to the development machine. Shared Dev only subscribes to Fast Refresh.
import HMRClient from "expo/src/async-require/hmr";

HMRClient.setup({ isEnabled: true });
