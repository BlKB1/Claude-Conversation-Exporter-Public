/*
 * Small WebExtension compatibility bridge for Chromium MV3 builds.
 *
 * Firefox provides `browser` natively, so it is left untouched. Chromium
 * versions without a native Promise-based `browser.runtime.onMessage` API
 * receive a facade that maps Promise and synchronous listener results to the
 * callback-based sendResponse contract (`return true` for async responses).
 */
(() => {
  "use strict";
  const root = globalThis;
  if (root.browser) return;
  if (!root.chrome) {
    throw new Error("Claude Exporter requires browser extension APIs.");
  }

  const namespaceCache = new WeakMap();
  const eventCache = new WeakMap();

  function wrapMessageEvent(event) {
    if (!event || (typeof event !== "object" && typeof event !== "function")) return event;
    if (eventCache.has(event)) return eventCache.get(event);

    const facade = new Proxy(event, {
      get(target, property) {
        if (property === "addListener") {
          return function addPromiseCompatibleListener(listener, ...extraArgs) {
            if (typeof listener !== "function") {
              throw new TypeError("runtime.onMessage listener must be a function");
            }
            const adaptedListener = (message, sender, sendResponse) => {
              let responseSent = false;
              const guardedSendResponse = value => {
                if (responseSent) return;
                responseSent = true;
                try { sendResponse(value); } catch (_) {}
              };

              const result = listener(message, sender, guardedSendResponse);
              if (result && typeof result.then === "function") {
                Promise.resolve(result).then(
                  value => { if (!responseSent) guardedSendResponse(value === undefined ? null : value); },
                  () => { if (!responseSent) guardedSendResponse({ ok: false, error: "message-handler-failed" }); }
                );
                return true;
              }

              // Chrome's callback contract does not send a response for a
              // synchronous object return. Bridge it to sendResponse while
              // preserving the conventional true/false callback semantics.
              if (!responseSent && result !== undefined && result !== true && result !== false) {
                guardedSendResponse(result);
                return false;
              }
              return result;
            };
            return target.addListener.call(target, adaptedListener, ...extraArgs);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    eventCache.set(event, facade);
    return facade;
  }

  function wrapNamespace(namespace, isRuntime = false) {
    if (!namespace || (typeof namespace !== "object" && typeof namespace !== "function")) return namespace;
    if (namespaceCache.has(namespace)) return namespaceCache.get(namespace);
    const facade = new Proxy(namespace, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (isRuntime && property === "onMessage") return wrapMessageEvent(value);
        if (typeof value === "function") return value.bind(target);
        if (value && typeof value === "object") return wrapNamespace(value, false);
        return value;
      }
    });
    namespaceCache.set(namespace, facade);
    return facade;
  }

  root.browser = new Proxy(root.chrome, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "runtime") return wrapNamespace(value, true);
      if (typeof value === "function") return value.bind(target);
      if (value && typeof value === "object") return wrapNamespace(value, false);
      return value;
    }
  });
})();
