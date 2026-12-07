const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('abu', Object.freeze({
  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  setupAuth: credentials => ipcRenderer.invoke('auth:setup', credentials),
  login: credentials => ipcRenderer.invoke('auth:login', credentials),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  clearSecret: service => ipcRenderer.invoke('settings:clear-secret', service),
  testService: service => ipcRenderer.invoke('service:test', service),
  getWordPressArticles: () => ipcRenderer.invoke('wordpress:articles'),
  createFihajArticle: input => ipcRenderer.invoke('fihaj:article:create', input),
  updateWordPressArticle: input => ipcRenderer.invoke('wordpress:article:update', input),
  deleteWordPressArticle: input => ipcRenderer.invoke('wordpress:article:delete', input),
  getFihajState: () => ipcRenderer.invoke('fihaj:state'),
  applyFihajStyle: id => ipcRenderer.invoke('fihaj:style:apply', id),
  publishFihajArticle: id => ipcRenderer.invoke('fihaj:article:publish', id),
  getNotifications: () => ipcRenderer.invoke('notifications:get'),
  clearNotifications: () => ipcRenderer.invoke('notifications:clear'),
  testMail: () => ipcRenderer.invoke('mail:test'),
  openWeb: () => ipcRenderer.invoke('web:open'),
  setupPhoneAccess: () => ipcRenderer.invoke('web:phone'),
  openExternal: url => ipcRenderer.invoke('external:open', url),
  runIntegrityScan: () => ipcRenderer.invoke('integrity:scan'),
  getMonitor: () => ipcRenderer.invoke('monitor:get'),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  getAppInfo: () => ipcRenderer.invoke('app:info')
}));
