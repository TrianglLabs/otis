import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron"
import { DESKTOP_CHANNELS, type DesktopApi } from "../contracts.js"

/** Electron reports a rejection as "Error invoking remote method '…': Error: <reason>". */
const invoke = (channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(channel, ...args).catch((error: Error) => {
    throw new Error(
      error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ""),
    )
  })

/** A main-to-renderer stream as a subscription that returns its unsubscribe. */
function listen<T>(channel: string, listener: (payload: T) => void) {
  const wrapped = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

const api: DesktopApi = {
  getSnapshot: () => invoke(DESKTOP_CHANNELS.getSnapshot),
  addNote: (runtime, answer, quote) => invoke(DESKTOP_CHANNELS.addNote, runtime, answer, quote),
  writeNote: (runtime, noteId) => invoke(DESKTOP_CHANNELS.writeNote, runtime, noteId),
  removeNote: (runtime, noteId) => invoke(DESKTOP_CHANNELS.removeNote, runtime, noteId),
  setAnswerLength: (runtime, answer, level) =>
    invoke(DESKTOP_CHANNELS.setAnswerLength, runtime, answer, level),
  getArtifact: (runtime, id, revision) =>
    invoke(DESKTOP_CHANNELS.getArtifact, runtime, id, revision),
  getArtifactAsset: (runtime, id, revision, src) =>
    invoke(DESKTOP_CHANNELS.getArtifactAsset, runtime, id, revision, src),
  closeArtifact: (runtime, id) => invoke(DESKTOP_CHANNELS.closeArtifact, runtime, id),
  openArtifact: (reference, version, runtime) =>
    invoke(DESKTOP_CHANNELS.openArtifact, reference, version, runtime),
  openPublishedArtifact: (artifactId, runtime) =>
    invoke(DESKTOP_CHANNELS.openPublishedArtifact, artifactId, runtime),
  saveArtifact: (runtime, id, revision) =>
    invoke(DESKTOP_CHANNELS.saveArtifact, runtime, id, revision),
  getWindowState: () => invoke(DESKTOP_CHANNELS.getWindowState),
  sendPrompt: (text, attachments, queue) =>
    invoke(DESKTOP_CHANNELS.sendPrompt, text, attachments, queue),
  stop: () => invoke(DESKTOP_CHANNELS.stop),
  respondToPermission: (id, allow) => invoke(DESKTOP_CHANNELS.respondToPermission, id, allow),
  selectSession: (id, dirName, at) => invoke(DESKTOP_CHANNELS.selectSession, id, dirName, at),
  focusSession: (runtime) => invoke(DESKTOP_CHANNELS.focusSession, runtime),
  openPane: (runtime, side) => invoke(DESKTOP_CHANNELS.openPane, runtime, side),
  closePane: (runtime) => invoke(DESKTOP_CHANNELS.closePane, runtime),
  soloPane: (runtime) => invoke(DESKTOP_CHANNELS.soloPane, runtime),
  replacePane: (target, runtime) => invoke(DESKTOP_CHANNELS.replacePane, target, runtime),
  searchSessions: (query) => invoke(DESKTOP_CHANNELS.searchSessions, query),
  startNewSession: () => invoke(DESKTOP_CHANNELS.startNewSession),
  openSessionAt: (workspacePath, sessionId, dirName) =>
    invoke(DESKTOP_CHANNELS.openSessionAt, workspacePath, sessionId, dirName),
  openWorkspace: (path) => invoke(DESKTOP_CHANNELS.openWorkspace, path),
  locateWorkspace: (path) => invoke(DESKTOP_CHANNELS.locateWorkspace, path),
  pickWorkspaceFolder: () => invoke(DESKTOP_CHANNELS.pickWorkspaceFolder),
  registerWorkspace: (dirName, path) => invoke(DESKTOP_CHANNELS.registerWorkspace, dirName, path),
  deleteSession: (id, dirName) => invoke(DESKTOP_CHANNELS.deleteSession, id, dirName),
  forkSession: (id, dirName, throughSeq) =>
    invoke(DESKTOP_CHANNELS.forkSession, id, dirName, throughSeq),
  setProject: (dirName, project) => invoke(DESKTOP_CHANNELS.setProject, dirName, project),
  pinSession: (id, dirName, pinned) => invoke(DESKTOP_CHANNELS.pinSession, id, dirName, pinned),
  readProjectInstructions: (dirName) => invoke(DESKTOP_CHANNELS.readProjectInstructions, dirName),
  writeProjectInstructions: (dirName, text) =>
    invoke(DESKTOP_CHANNELS.writeProjectInstructions, dirName, text),
  refreshSessions: () => invoke(DESKTOP_CHANNELS.refreshSessions),
  listModels: () => invoke(DESKTOP_CHANNELS.listModels),
  listModelCatalogs: () => invoke(DESKTOP_CHANNELS.listModelCatalogs),
  listModelScores: () => invoke(DESKTOP_CHANNELS.listModelScores),
  setModelsHidden: (provider, ids, hidden) =>
    invoke(DESKTOP_CHANNELS.setModelsHidden, provider, ids, hidden),
  setModelFavorite: (key, favorite) => invoke(DESKTOP_CHANNELS.setModelFavorite, key, favorite),
  setSkillHidden: (name, hidden) => invoke(DESKTOP_CHANNELS.setSkillHidden, name, hidden),
  setPrimeTeamId: (teamId) => invoke(DESKTOP_CHANNELS.setPrimeTeamId, teamId),
  selectModel: (id) => invoke(DESKTOP_CHANNELS.selectModel, id),
  cancelModelSelection: () => invoke(DESKTOP_CHANNELS.cancelModelSelection),
  getSubagentTrace: (toolCallId, seen) =>
    invoke(DESKTOP_CHANNELS.getSubagentTrace, toolCallId, seen),
  setAgentsPanelVisible: (visible) => invoke(DESKTOP_CHANNELS.setAgentsPanelVisible, visible),
  setWorkspacePanelWidth: (tab, width) =>
    invoke(DESKTOP_CHANNELS.setWorkspacePanelWidth, tab, width),
  setServe: (enabled, host) => invoke(DESKTOP_CHANNELS.setServe, enabled, host),
  markAchievementsSeen: () => invoke(DESKTOP_CHANNELS.markAchievementsSeen),
  saveRoutine: (routine) => invoke(DESKTOP_CHANNELS.saveRoutine, routine),
  deleteRoutine: (id) => invoke(DESKTOP_CHANNELS.deleteRoutine, id),
  runRoutine: (id) => invoke(DESKTOP_CHANNELS.runRoutine, id),
  cancelRoutine: (id) => invoke(DESKTOP_CHANNELS.cancelRoutine, id),
  listMemory: () => invoke(DESKTOP_CHANNELS.listMemory),
  rememberFact: (scope, fact) => invoke(DESKTOP_CHANNELS.rememberFact, scope, fact),
  forgetFact: (scope, fact) => invoke(DESKTOP_CHANNELS.forgetFact, scope, fact),
  listOtherAgents: () => invoke(DESKTOP_CHANNELS.listOtherAgents),
  importOtherAgent: (id, picks) => invoke(DESKTOP_CHANNELS.importOtherAgent, id, picks),
  setOtherAgentsEnabled: (enabled) => invoke(DESKTOP_CHANNELS.setOtherAgentsEnabled, enabled),
  setTheme: (theme) => invoke(DESKTOP_CHANNELS.setTheme, theme),
  setTextSize: (textSize) => invoke(DESKTOP_CHANNELS.setTextSize, textSize),
  setAppIcon: (appIcon) => invoke(DESKTOP_CHANNELS.setAppIcon, appIcon),
  setLanguage: (language) => invoke(DESKTOP_CHANNELS.setLanguage, language),
  setThinkingVisible: (visible) => invoke(DESKTOP_CHANNELS.setThinkingVisible, visible),
  setNotifyOnCompletion: (enabled) => invoke(DESKTOP_CHANNELS.setNotifyOnCompletion, enabled),
  setKeepAwake: (enabled) => invoke(DESKTOP_CHANNELS.setKeepAwake, enabled),
  setOfflineFallback: (enabled) => invoke(DESKTOP_CHANNELS.setOfflineFallback, enabled),
  setAlertSound: (enabled) => invoke(DESKTOP_CHANNELS.setAlertSound, enabled),
  setLocalThinking: (model, level) => invoke(DESKTOP_CHANNELS.setLocalThinking, model, level),
  setPermissionMode: (mode) => invoke(DESKTOP_CHANNELS.setPermissionMode, mode),
  openHostedKeyPage: (provider) => invoke(DESKTOP_CHANNELS.openHostedKeyPage, provider),
  sendFeedback: () => invoke(DESKTOP_CHANNELS.sendFeedback),
  setHostedApiKey: (provider, apiKey) => invoke(DESKTOP_CHANNELS.setHostedApiKey, provider, apiKey),
  connectLocalServers: (endpoints) => invoke(DESKTOP_CHANNELS.connectLocalServers, endpoints),
  deleteLocalModel: (id) => invoke(DESKTOP_CHANNELS.deleteLocalModel, id),
  discoverHuggingFace: () => invoke(DESKTOP_CHANNELS.discoverHuggingFace),
  searchHuggingFace: (filter) => invoke(DESKTOP_CHANNELS.searchHuggingFace, filter),
  getHuggingFaceModel: (repo) => invoke(DESKTOP_CHANNELS.getHuggingFaceModel, repo),
  addLocalModel: (id) => invoke(DESKTOP_CHANNELS.addLocalModel, id),
  cancelModelDownload: (id) => invoke(DESKTOP_CHANNELS.cancelModelDownload, id),
  checkLocalModelUpdates: () => invoke(DESKTOP_CHANNELS.checkLocalModelUpdates),
  getLlamaCpp: () => invoke(DESKTOP_CHANNELS.getLlamaCpp),
  setLlamaCppBuild: (build) => invoke(DESKTOP_CHANNELS.setLlamaCppBuild, build),
  setLlamaCppAutoUpdate: (enabled) => invoke(DESKTOP_CHANNELS.setLlamaCppAutoUpdate, enabled),
  listSkills: () => invoke(DESKTOP_CHANNELS.listSkills),
  installSkills: (url) => invoke(DESKTOP_CHANNELS.installSkills, url),
  updateSkills: (id) => invoke(DESKTOP_CHANNELS.updateSkills, id),
  removeSkills: (id) => invoke(DESKTOP_CHANNELS.removeSkills, id),
  setDebugMode: (enabled) => invoke(DESKTOP_CHANNELS.setDebugMode, enabled),
  checkForUpdates: () => invoke(DESKTOP_CHANNELS.checkForUpdates),
  installUpdate: () => invoke(DESKTOP_CHANNELS.installUpdate),
  connectRemote: (url, token) => invoke(DESKTOP_CHANNELS.connectRemote, url, token),
  disconnectRemote: () => invoke(DESKTOP_CHANNELS.disconnectRemote),
  openTerminal: () => invoke(DESKTOP_CHANNELS.openTerminal),
  writeTerminal: (data) => invoke(DESKTOP_CHANNELS.writeTerminal, data),
  resizeTerminal: (cols, rows) => invoke(DESKTOP_CHANNELS.resizeTerminal, cols, rows),
  closeTerminal: () => invoke(DESKTOP_CHANNELS.closeTerminal),
  subscribeTerminal: (listener) => listen(DESKTOP_CHANNELS.terminal, listener),
  subscribeWindowState: (listener) => listen(DESKTOP_CHANNELS.windowState, listener),
  subscribe: (listener) => listen(DESKTOP_CHANNELS.event, listener),
}

contextBridge.exposeInMainWorld("otis", api)
