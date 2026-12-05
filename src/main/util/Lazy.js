// A stand-in for an object that only exists later (the database opens after the app is ready): every method call is
// forwarded to whatever get() returns at the time of the call.
class Lazy {
  static proxy(get) { return new Proxy({}, { get: (_target, name) => (...args) => get()[name](...args) }); }
}

module.exports = Lazy;
