// A controller answers the window's calls (ipcRenderer.invoke) for one area. It only translates: arguments from the
// window are checked and handed to services; the work happens in services, connectors and models.
class IpcController {
  constructor() { if (new.target === IpcController) throw new TypeError('IpcController is an interface: extend it'); }
  // { 'channel:name': (...args) => result }
  routes() { throw new Error(`${this.constructor.name}: routes() isn't implemented`); }
  // an action whose answer is the settings as the window may see them (the subclass passes publicConfig in)
  withConfig(action, publicConfig) { return async (...args) => { await action(...args); return publicConfig.build(); }; }
  register(ipcMain) {
    for (const [channel, handler] of Object.entries(this.routes())) ipcMain.handle(channel, (_ipcEvent, ...args) => handler(...args));
  }
}

module.exports = IpcController;
