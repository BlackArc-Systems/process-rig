// Shapes of keys and tokens that must not be written to a workspace or imported as factory source.
// Plain patterns with no Node imports, so Studio can check an upload before it is sent.
const secretShapes = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/]
export const hasSecretShape = (text) => secretShapes.some((pattern) => pattern.test(text))
