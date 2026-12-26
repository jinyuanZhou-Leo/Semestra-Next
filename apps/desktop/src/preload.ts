import type { DesktopBridge } from '@semestra/desktop-bridge'
import { BRIDGE_PROTOCOL } from '@semestra/desktop-bridge'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { ABOUT, OPENS, PAGE, START, type AboutBridge, type StartBridge } from './ipc.ts'

/** Runs before the page, sandboxed, and gives it the calls it may make: nothing else crosses. */

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const heard = (_event: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, heard)
  return () => ipcRenderer.off(channel, heard)
}

if (location.host === 'semestra') {
  let save: () => Promise<void> = async () => undefined
  // Always answered: a page with nothing to save does not hold up the app.
  ipcRenderer.on(PAGE.save, () => {
    void save()
      .catch(() => undefined)
      .then(() => ipcRenderer.send(PAGE.saved))
  })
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
    setConnections: (change) => ipcRenderer.invoke(PAGE.setConnections, change),
    setLocalAi: (on) => ipcRenderer.invoke(PAGE.localAi, on),
    notify: (notification) => ipcRenderer.invoke(PAGE.notify, notification),
    openWindow: (window) => ipcRenderer.invoke(PAGE.openWindow, window),
    openInMain: (url) => ipcRenderer.invoke(PAGE.openInMain, url),
    signIn: (request) => ipcRenderer.invoke(PAGE.signIn, request),
    cancelSignIn: () => ipcRenderer.invoke(PAGE.cancelSignIn),
    onNavigate: (listener) => {
      const stop = listen(PAGE.navigate, listener)
      ipcRenderer.send(PAGE.listening)
      return stop
    },
    setAppearance: (appearance) => ipcRenderer.invoke(PAGE.setAppearance, appearance),
    setMenu: (menu) => ipcRenderer.invoke(PAGE.setMenu, menu),
    showMenu: (at) => ipcRenderer.invoke(PAGE.showMenu, at),
    setTray: (tray) => ipcRenderer.invoke(PAGE.setTray, tray),
    fitPanel: (height) => ipcRenderer.invoke(PAGE.fitPanel, height),
    onCommand: (listener) => listen(PAGE.command, listener),
    onSave: (listener) => {
      save = listener
    },
    onWake: (listener) => listen(PAGE.woke, listener),
    setProgress: (share) => ipcRenderer.invoke(PAGE.setProgress, share),
    files: {
      prepareDrag: (files) => ipcRenderer.invoke(PAGE.prepareDrag, files),
      drag: (prepared) => ipcRenderer.invoke(PAGE.drag, prepared),
      areCopies: (files) =>
        ipcRenderer.invoke(
          PAGE.areCopies,
          files.map((file) => webUtils.getPathForFile(file)),
        ),
      opens: OPENS,
      open: (url) => ipcRenderer.invoke(PAGE.openFile, url),
      hasOpened: () => ipcRenderer.invoke(PAGE.hasOpened),
      takeOpened: () => ipcRenderer.invoke(PAGE.takeOpened),
      onOpened: (listener) => listen(PAGE.opened, listener),
    },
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

if (location.host === 'about') {
  const bridge: AboutBridge = {
    state: () => ipcRenderer.invoke(ABOUT.state),
    onState: (listener) => void listen(ABOUT.state, listener),
    call: (action) => ipcRenderer.invoke(ABOUT[action]),
  }
  contextBridge.exposeInMainWorld('semestraAbout', bridge)
}
