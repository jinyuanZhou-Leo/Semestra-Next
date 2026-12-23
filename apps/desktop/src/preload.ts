import type { DesktopBridge } from '@semestra/desktop-bridge'
import { BRIDGE_PROTOCOL } from '@semestra/desktop-bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE, START, type StartBridge } from './ipc.ts'

/** Runs before the page, sandboxed, and gives it the calls it may make: nothing else crosses. */

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const heard = (_event: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, heard)
  return () => ipcRenderer.off(channel, heard)
}

if (location.host === 'semestra') {
  const bridge: DesktopBridge = {
    protocol: BRIDGE_PROTOCOL,
    state: () => ipcRenderer.invoke(PAGE.state),
    onState: (listener) => listen(PAGE.state, listener),
    change: (settings) => ipcRenderer.invoke(PAGE.change, settings),
    chooseBackupFolder: () => ipcRenderer.invoke(PAGE.chooseBackupFolder),
    resetBackupFolder: () => ipcRenderer.invoke(PAGE.resetBackupFolder),
    openFolder: (folder) => ipcRenderer.invoke(PAGE.openFolder, folder),
    checkForUpdate: () => ipcRenderer.invoke(PAGE.check),
    restart: () => ipcRenderer.invoke(PAGE.restart),
    setLocalAi: (on) => ipcRenderer.invoke(PAGE.localAi, on),
    notify: (notification) => ipcRenderer.invoke(PAGE.notify, notification),
    onNavigate: (listener) => listen(PAGE.navigate, listener),
  }
  contextBridge.exposeInMainWorld('semestraDesktop', bridge)
}

if (location.host === 'start') {
  const bridge: StartBridge = {
    state: () => ipcRenderer.invoke(START.state),
    onState: (listener) => void listen(START.state, listener),
    call: (action) => ipcRenderer.invoke(START[action]),
  }
  contextBridge.exposeInMainWorld('semestraStart', bridge)
}
