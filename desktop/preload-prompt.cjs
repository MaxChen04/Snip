// Preload for prompt windows only: the chosen button and the content height, nothing else.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("snipPrompt", {
  answer: index => ipcRenderer.send("snip:prompt-answer", index),
  size: height => ipcRenderer.send("snip:prompt-size", height),
})
