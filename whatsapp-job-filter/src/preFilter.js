// Checks whether this message is only a "standalone link" (one or more links with no real text around them)
// Standalone links with no context are rarely enough to evaluate a job opportunity, so we exclude them right away
const settings = require('./settings');

function isStandaloneLink(text) {
  // We strip any links from the text and check whether anything meaningful remains
  const urlRegex = /(https?:\/\/|www\.)\S+/gi;
  const withoutUrls = text.replace(urlRegex, '').trim();

  // If the text has a link and after removing it fewer than preFilter.standaloneLinkMinText characters remain (settings.json), it is a standalone link with insufficient context
  const hadUrl = urlRegex.test(text);
  return hadUrl && withoutUrls.length < settings.get('preFilter.standaloneLinkMinText');
}

module.exports = { isStandaloneLink };
