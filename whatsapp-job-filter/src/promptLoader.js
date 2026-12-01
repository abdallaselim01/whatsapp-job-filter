// This module reads the prompt.md file (the full prompt: instructions + criteria + response format) and reloads it automatically.
// Every time you edit and save it - without restarting the whole system.
// The file must contain {{MESSAGE}} exactly once (the place for the message text). If an edit breaks that, it is ignored and the last valid version keeps running.

const fs = require('fs');
const path = require('path');
const chokidar = require('chokidar');

// Your own prompt.md is used when it exists; otherwise the shipped prompt.example.md, so a fresh clone runs out of the box.
const OWN_PROMPT = path.join(__dirname, '..', 'prompt.md');
const PROMPT_PATH = fs.existsSync(OWN_PROMPT) ? OWN_PROMPT : path.join(__dirname, '..', 'prompt.example.md');
const PLACEHOLDER = '{{MESSAGE}}';

let currentPrompt = '';

function countPlaceholders(text) {
  return text.split(PLACEHOLDER).length - 1;
}

function loadPrompt() {
  try {
    const text = fs.readFileSync(PROMPT_PATH, 'utf-8').replace(/\r\n/g, '\n');
    const n = countPlaceholders(text);
    if (n !== 1) {
      console.error('⚠️  prompt.md must contain ' + PLACEHOLDER + ' exactly once (found ' + n + '). The edit was ignored' + (currentPrompt ? ' and the last valid version stays in use.' : '.'));
      return;
    }
    currentPrompt = text;
    console.log('📋 Prompt loaded (' + currentPrompt.length + ' chars)');
  } catch (err) {
    console.error('⚠️  Error reading prompt.md:', err.message);
  }
}

// Builds the final prompt with the message text. Replacement uses a function so symbols like $& or $1 inside the message are not interpreted.
function buildPrompt(messageText) {
  if (!currentPrompt) throw new Error('The prompt is not loaded (prompt.md)');
  const sanitized = String(messageText).replace(/"""/g, '\\"\\"\\"');
  return currentPrompt.replace(PLACEHOLDER, () => sanitized);
}

function watchPrompt() {
  loadPrompt();
  chokidar.watch(PROMPT_PATH).on('change', () => {
    console.log('\n🔄 Change detected in prompt.md - reloading...');
    loadPrompt();
  });
}

module.exports = { buildPrompt, watchPrompt };
