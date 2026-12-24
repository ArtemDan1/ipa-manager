'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  call: async (name, arg) => {
    const r = await ipcRenderer.invoke(name, arg);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
});
