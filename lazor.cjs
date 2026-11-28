// Loads the LazorKit SDK in plain Node. The package bundles its React Native
// provider in the same file, so the RN-only modules are stubbed out here; the
// client, instruction builders and Actions do not touch them.
const Module = require('module');

const STUBS = new Set([
  'react-native',
  'expo-web-browser',
  '@react-native-async-storage/async-storage',
  'react-native-get-random-values',
]);

const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (STUBS.has(request)) {
    return new Proxy({}, { get: (_t, k) => (k === '__esModule' ? false : () => undefined) });
  }
  return realLoad.call(this, request, parent, isMain);
};

const sdk = require('@lazorkit/wallet-mobile-adapter');
Module._load = realLoad;

module.exports = sdk;
