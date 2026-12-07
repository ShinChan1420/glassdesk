const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...callArguments) => ipcRenderer.invoke(channel, ...callArguments);

contextBridge.exposeInMainWorld('api', {
  platform: process.platform, // win32 | darwin | linux: the title bar puts the window buttons on the matching side
  config: call('config:get'),
  uiState: call('ui-state:get'),
  setUiState: call('ui-state:set'),
  googleConnect: call('google:connect'),
  microsoftConnect: call('ms:connect'),
  accountReconnect: call('account:reconnect'),
  accountRemove: call('account:remove'),
  mail: call('mail:fetch'),
  jiraConnect: call('jira:connect'),
  jiraDisconnect: call('jira:disconnect'),
  jira: call('jira:fetch'),
  mondayConnect: call('monday:connect'),
  mondayDisconnect: call('monday:disconnect'),
  monday: call('monday:query'), // (graphql, variables) -> data

  salesforceConnect: call('sf:connect'),
  salesforceDisconnect: call('sf:disconnect'),
  salesforce: call('sf:fetch'),
  codeConnect: call('code:connect'),
  codeDisconnect: call('code:disconnect'),
  code: call('code:fetch'),
  asanaConnect: call('asana:connect'),
  asanaWorkspace: call('asana:workspace'),
  asanaDisconnect: call('asana:disconnect'),
  aiConnect: call('ai:connect'), // (provider, { mode, key })
  aiPlatform: call('ai:platform'),
  signInCancel: call('signin:cancel'),
  aiDetect: call('ai:detect'),
  aiRecheck: call('ai:recheck'),
  aiDisconnect: call('ai:disconnect'),
  aiRouting: call('ai:routing'),
  aiOverride: call('ai:override'), // (taskId, activity, { provider, model } | null)
  aiPermissions: call('ai:permissions'),
  analyze: call('ai:analyze'),
  aiCancel: call('ai:cancel'),
  aiCached: call('ai:cached'),
  aiSave: call('ai:save'),
  everhourConnect: call('everhour:connect'),
  everhourDisconnect: call('everhour:disconnect'),
  everhour: call('everhour:fetch'),
  asana: call('asana:fetch'),
  links: call('links:get'),
  codeLinks: call('code-links:get'),
  setCodeLinks: call('code-links:set'),
  urgency: call('urgency:get'),
  filters: call('filters:get'),
  setFilters: call('filters:set'),
  categories: call('categories:get'),
  setCategories: call('categories:set'), // (setup) -> { setup, problems }
  planFocus: call('focus:plan'), // ({ today, items }) -> { focus, upcoming, notes, by, model }
  suggestCategories: call('categories:suggest'), // ({ words, current, sample }) -> a proposal with questions
  setUrgency: call('urgency:set'),
  setLinks: call('links:set'),
  open: call('open:external'),
  copyText: call('clipboard:write'),
  pin: call('ui:pin'),
  widget: call('ui:widget'),
  openAtLogin: call('ui:openAtLogin'),
  showWindow: call('win:show'),
  attachments: call('asana:attachments'),
  upload: call('asana:upload'),
  handoff: call('handoff:task'),
  reviewOptions: call('review:options'),
  reviewStart: call('review:start'),
  reviewPickFolder: call('review:pickFolder'),
  mcpEnable: call('mcp:enable'),
  mcpDisable: call('mcp:disable'),
  mcpShare: call('mcp:share'),
  teamExport: call('team:export'),
  contextGet: call('context:get'),
  contextRefresh: call('context:refresh'), // (gid, codeItems)
  contextEdit: call('context:edit'), // (gid, baseRevision, ops)
  contextHistory: call('context:history'),
  contextRestore: call('context:restore'), // (gid, revision, baseRevision)
  contextExport: call('context:export'),
  handoffPreview: call('handoff:preview'), // (gid, stage)
  handoffStart: call('handoff:start'), // (gid, stage, { codeItems, reviewFolder })
  handoffList: call('handoff:list'),
  handoffCheck: call('handoff:check'),
  handoffApprove: call('handoff:approve'),
  handoffDecline: call('handoff:decline'),
  handoffResolve: call('handoff:resolve'), // (id, 'apply' | 'reject')
  handoffInspect: call('handoff:inspect'), // (id, 'accepted' | 'rejected', note)
  handoffCancel: call('handoff:cancel'),
  handoffOpen: call('handoff:open'),
  handoffPickFolder: call('handoff:pickFolder'),
  handoffRules: call('handoff:rules'),
  handoffSetRules: call('handoff:setRules'),
  handoffSetChecks: call('handoff:setChecks'),
  handoffTestRule: call('handoff:testRule'),
  onHandoffChanged: (listener) => ipcRenderer.on('handoff:changed', (_ipcEvent, change) => listener(change)),
  automationChatSend: call('automation:chatSend'),
  automationChatGet: call('automation:chatGet'),
  automationChats: call('automation:chats'),
  automations: call('automation:list'),
  automationVersions: call('automation:versions'),
  automationSave: call('automation:save'),
  automationEnable: call('automation:enable'), // (id, enabled)
  automationRemove: call('automation:remove'),
  automationPreview: call('automation:preview'), // (id, inputs)
  automationTest: call('automation:test'), // (id, inputs, { runAi })
  automationStart: call('automation:start'), // (id, inputs)
  automationRuns: call('automation:runs'), // ({ automationId, statuses, limit })
  automationRun: call('automation:run'),
  automationApprove: call('automation:approve'), // (runId, step, payloadHash)
  automationDecline: call('automation:decline'), // (runId, step)
  automationCancel: call('automation:cancel'),
  automationReconcile: call('automation:reconcile'), // (runId, 'check' | 'confirmed' | 'retry' | 'cancel')
  automationStopAll: call('automation:stopAll'),
  automationResumeAll: call('automation:resumeAll'),
  automationUnattended: call('automation:unattended'),
  automationPrUpdate: call('automation:prUpdate'), // (inputs, key)
  automationEvents: call('automation:events'), // ([events]) from mail and code refreshes
  automationListening: call('automation:listening'),
  automationUpcoming: call('automation:upcoming'),
  automationTriggerInfo: call('automation:triggerInfo'),
  automationKeys: call('automation:keys'),
  automationKeyCreate: call('automation:keyCreate'), // (name, [automationIds]) -> { token (shown once), credential }
  automationKeyRevoke: call('automation:keyRevoke'),
  automationSecrets: call('automation:secrets'), // -> [{ name, savedAt }]: the keys themselves never come to the window
  automationSecretSet: call('automation:secretSet'), // (name, value) -> the list
  automationSecretRemove: call('automation:secretRemove'),
  automationFollowers: call('automation:followers'),
  automationStartAfter: call('automation:startAfter'), // (runId, automationId): you hand a finished run's task to another automation
  automationRetry: call('automation:retry'),
  automationAcknowledge: call('automation:acknowledge'),
  automationAttention: call('automation:attention'), // { runs: [...needing you], problems: [...refusals with no run] }
  automationDismissProblems: call('automation:dismissProblems'),
  onAutomationChanged: (listener) => ipcRenderer.on('automation:changed', (_ipcEvent, change) => listener(change)),
  teamImport: call('team:import'),
  onLinks: (listener) => ipcRenderer.on('links:changed', (_ipcEvent, links) => listener(links)),
  onTimerChanged: (listener) => ipcRenderer.on('timer:changed', () => listener()),
  onOpenTask: (listener) => ipcRenderer.on('open-task', (_ipcEvent, gid) => listener(gid)),
  setTheme: call('ui:theme'),
  pickWallpaper: call('wallpaper:pick'),
  wallpaper: call('wallpaper:get'),
  quit: call('win:quit'),
  setCloseAction: call('ui:closeAction'),
  onCloseRequest: (listener) => ipcRenderer.on('close-request', () => listener()),
  onUi: (listener) => ipcRenderer.on('ui:changed', (_ipcEvent, ui) => listener(ui)),
});
