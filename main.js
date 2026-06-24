const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  // Очистка кэша при запуске
  mainWindow.webContents.session.clearCache(() => {
    console.log('✅ Кэш очищен');
  });

  // Загрузка с параметром, чтобы обойти кэш
  mainWindow.loadURL(`file://${path.join(__dirname, 'index.html')}?v=${Date.now()}`);
  mainWindow.webContents.openDevTools();
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

const RECIPES_PATH = path.join(app.getPath('userData'), 'recipes.json');

ipcMain.handle('load-recipes', async () => {
  try {
    const data = fs.readFileSync(RECIPES_PATH, 'utf8');
    return JSON.parse(data);
  } catch {
    return [];
  }
});

ipcMain.handle('save-recipes', async (event, recipes) => {
  try {
    fs.writeFileSync(RECIPES_PATH, JSON.stringify(recipes, null, 2), 'utf8');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('export-text', async (event, text) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Сохранить текстовый план',
    defaultPath: 'plan.txt',
    filters: [{ name: 'Text files', extensions: ['txt'] }]
  });
  if (!result.canceled && result.filePath) {
    fs.writeFileSync(result.filePath, text, 'utf8');
    return { success: true };
  }
  return { success: false };
});