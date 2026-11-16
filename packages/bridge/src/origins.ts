export const HOSTED_ORIGIN = 'https://ratchet-hybrid-ai.web.app' as const;
export const HOSTED_MATCH_PATTERN = `${HOSTED_ORIGIN}/*` as const;

// The ID Chrome derives from the public half of ~/.config/ratchet/extension-key.pem, a key kept
// outside the repo: the first 32 hex characters of the SHA-256 of its DER public key, 0-f mapped
// to a-p. The extension manifest key and the Hosting CSP must name this same ID.
export const EXTENSION_ID = 'hgabgakdlmidjikncmfdemclbpfffcom' as const;
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}` as const;
