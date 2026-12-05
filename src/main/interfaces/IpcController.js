// A controller answers the window's calls (ipcRenderer.invoke) for one area. It only translates: arguments from the
// window are checked and handed to services; the work happens in services, connectors and models.
class IpcController {
  constructor() { if (new.target === IpcController) throw new TypeError('IpcController is an interface: extend it'); }
  // { 'channel:name': (...args) => result }
  routes() { throw new Error(`${this.constructor.name}: routes() isn't implemented`); }
  register(ipcMain) {
    for (const [channel, handler] of Object.entries(this.routes())) ipcMain.handle(channel, (_ipcEvent, ...args) => handler(...args));
  }
}

module.exports = IpcController;
