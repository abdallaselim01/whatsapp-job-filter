// Deterministic check (no AI) that excludes common patterns that are not real job ads, before they even reach the AI providers.
//
// Domain vocabulary lives in domain_terms.json (your own list, not tracked by git); domain_terms.example.json is the shipped template.
// Terms must be written in the normalized form used below (ة -> ه, ى -> ي), because matching runs on normalized text.
const fs = require('fs');
const path = require('path');

const TERMS_FILE = path.join(__dirname, '..', 'domain_terms.json');
const EXAMPLE_FILE = path.join(__dirname, '..', 'domain_terms.example.json');

const LITERAL_KEYS = ['domainWords', 'adminRulePhrases']; // plain phrases
const PATTERN_KEYS = ['requestWords', 'jobNouns', 'jobSeekerPatterns', 'cvServiceWords', 'rentalWords', 'equipmentWords']; // regular expressions

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// An empty list switches its rule off (null never matches).
function buildPattern(list, literal) {
  return list.length ? new RegExp((literal ? list.map(escapeRe) : list).join('|'), 'i') : null;
}
function readTerms(file) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const key of [...LITERAL_KEYS, ...PATTERN_KEYS]) {
    if (!Array.isArray(cfg[key]) || cfg[key].some((t) => typeof t !== 'string' || !t.trim())) {
      throw new Error(`${path.basename(file)}: ${key} must be a list of non-empty strings`);
    }
    out[key] = buildPattern(cfg[key], LITERAL_KEYS.includes(key));
  }
  out.hiring = buildPattern([...cfg.requestWords, ...cfg.jobNouns], false);
  return out;
}
const matches = (key, text) => { const re = currentTerms()[key]; return !!re && re.test(text); };

// Hot-reloaded: the file is re-read when its modification time changes; an invalid edit keeps the previous terms.
let terms = null;
let termsStamp = null;
function currentTerms() {
  const file = fs.existsSync(TERMS_FILE) ? TERMS_FILE : EXAMPLE_FILE;
  let stamp = null;
  try { stamp = file + ':' + fs.statSync(file).mtimeMs; } catch (_) { /* handled by readTerms below */ }
  if (terms && (stamp === null || stamp === termsStamp)) return terms;
  try {
    terms = readTerms(file);
  } catch (err) {
    if (!terms) throw err; // at startup an invalid file stops the server with a clear message
    console.error('Domain terms file is invalid, keeping the previous terms:', err.message);
  }
  termsStamp = stamp;
  return terms;
}
currentTerms();

function normalizeArabic(text) {
  return text.replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}

// A real job ad whose poster also added links to their groups in the same message (examples: an ad followed by 20 invite links, or an ad followed by the company website link and two group links).
// Such a message is not pure promotion: after removing the links it must contain a hiring word + a domain word (domain_terms.json), so it goes to the AI instead of being excluded.
// There is no minimum length: measured on 29,051 messages (26 Jul - 25 Oct 2026), the result was the same (36 texts) from 0 to 60 characters, and an 80-character limit would have excluded a real hiring ad (67 characters).
// Promotion of groups and agencies that is all links, or just an agency name with no actual request, stays excluded.
function hasRealJobAdContent(normalizedText) {
  const body = normalizedText.replace(/https?:\/\/\S+|chat\.whatsapp\.com\S*|t\.me\/\S*/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!body) return false;
  const hasHiringWord = matches('hiring', body);
  const hasDomainWord = matches('domainWords', body);
  return hasHiringWord && hasDomainWord;
}

// A promotional message for a group/channel (WhatsApp or Telegram): an invite link excludes it, unless it is an actual job ad (hasRealJobAdContent)
function isGroupPromotion(normalizedText) {
  const hasInviteLink = /chat\.whatsapp\.com|t\.me\//i.test(normalizedText);
  return hasInviteLink && !hasRealJobAdContent(normalizedText);
}

function isAdminRulesMessage(normalizedText) {
  return matches('adminRulePhrases', normalizedText);
}

function isJobSeekerPost(normalizedText) {
  return matches('jobSeekerPatterns', normalizedText);
}

// A general promotional ad for a company's/agency's services (not a hiring request) - its sign: several service bullets (✅) without any explicit hiring word
// or an ad for a CV/resume writing service (it uses the word "عايز" but here it means "I want a service", not "I want to hire")
function isServiceAdvertisement(rawText, normalizedText) {
  const checkmarkCount = (rawText.match(/✅/g) || []).length;
  const hasHiringWord = matches('requestWords', normalizedText);
  const isCvService = matches('cvServiceWords', normalizedText);

  if (isCvService && checkmarkCount >= 2) return true; // CV service ad - always excluded regardless of hiring words
  return checkmarkCount >= 3 && !hasHiringWord;
}

// A request to rent or borrow a device/equipment - not a job offer at all
function isEquipmentRentalRequest(normalizedText) {
  const hasRentalWord = matches('rentalWords', normalizedText);
  const hasEquipmentWord = matches('equipmentWords', normalizedText);
  return hasRentalWord && hasEquipmentWord;
}

function isStructurallyExcluded(text) {
  const normalized = normalizeArabic(text.toLowerCase());
  return (
    isGroupPromotion(normalized) ||
    isAdminRulesMessage(normalized) ||
    isJobSeekerPost(normalized) ||
    isServiceAdvertisement(text, normalized) ||
    isEquipmentRentalRequest(normalized)
  );
}

module.exports = { isStructurallyExcluded };