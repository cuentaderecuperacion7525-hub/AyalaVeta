/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7b16fee0'], (function (workbox) { 'use strict';

  self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
      self.skipWaiting();
    }
  });

  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "c9d48e9a3ef01fb249362bc85e492b2f"
  }, {
    "url": "pwa-512x512.png",
    "revision": "1a0492f76cd354c68c87416302087205"
  }, {
    "url": "pwa-192x192.png",
    "revision": "8e223542de750bb668438756e62de5b8"
  }, {
    "url": "index.html",
    "revision": "55ab72abbcdc581b58c7be9d39bba5c8"
  }, {
    "url": "icon.svg",
    "revision": "3c8f4d76a0d76ac3efbef686921bfac9"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "069442e8b9cb53d2ceb746b18343badb"
  }, {
    "url": "assets/workbox-window.prod.es5-XocebZZQ.js",
    "revision": null
  }, {
    "url": "assets/index-wIt5jQtp.css",
    "revision": null
  }, {
    "url": "assets/index-DT-5qbRI.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "069442e8b9cb53d2ceb746b18343badb"
  }, {
    "url": "icon.svg",
    "revision": "3c8f4d76a0d76ac3efbef686921bfac9"
  }, {
    "url": "pwa-192x192.png",
    "revision": "8e223542de750bb668438756e62de5b8"
  }, {
    "url": "pwa-512x512.png",
    "revision": "1a0492f76cd354c68c87416302087205"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "c9d48e9a3ef01fb249362bc85e492b2f"
  }, {
    "url": "manifest.webmanifest",
    "revision": "82dcd0c9ef93550f0942921e847fe49e"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api\//]
  }));
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "gstatic-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
