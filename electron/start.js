// The desktop app's start page, while Roomside's server starts (electron/main.mjs sends its status).
const show = id => { for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== id; };
const defaultFolderMessage = document.getElementById('folder-message').textContent;

window.roomsideApp.onStatus(status => {
  if (status.state === 'folder') {
    document.getElementById('folder-message').textContent = status.message || defaultFolderMessage;
    show('folder');
  } else if (status.state === 'error') {
    document.getElementById('error-message').textContent = status.message;
    document.getElementById('log').textContent = `Details: ${status.log}`;
    show('error');
  } else show('starting');
});
document.getElementById('choose').addEventListener('click', () => void window.roomsideApp.chooseFolder());
document.getElementById('choose-other').addEventListener('click', () => void window.roomsideApp.chooseFolder());
document.getElementById('retry').addEventListener('click', () => void window.roomsideApp.retry());
// Minimize and close, where Windows and Linux would show them (the Mac keeps its own window buttons).
if (window.roomsideApp.platform !== 'darwin') {
  const controls = document.getElementById('window-controls');
  controls.hidden = false;
  for (const button of controls.querySelectorAll('button')) button.addEventListener('click', () => window.roomsideApp.windowControl(button.dataset.action));
}
