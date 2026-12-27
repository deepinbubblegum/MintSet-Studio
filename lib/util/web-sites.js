/**
 * Reads a list of sites that a person typed, such as "go.th, *.ac.th"
 * @param {string} text
 * @returns {string[] | null} host names, or null when one of them is none
 */
export function parseSites(text) {
  const sites = [];
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const name = part.replace(/^https?:\/\//i, '').replace(/^\*?\./, '');
    const url = URL.parse ? URL.parse(`http://${name}`) : URL.canParse(`http://${name}`) && new URL(`http://${name}`);
    if (!url || !/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(url.hostname)) return null;
    sites.push(url.hostname.replace(/^www\./, ''));
  }
  return [...new Set(sites)];
}

/** Whether an address belongs to one of the sites, or to any when there are none */
export function isOnSites(url, sites) {
  const { hostname } = new URL(url);
  return sites.length === 0 || sites.some(site => hostname === site || hostname.endsWith(`.${site}`));
}
