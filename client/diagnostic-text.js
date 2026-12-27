// Remove credentials before truncating a message for console or file output.
function diagnosticText(text) {
  return String(text)
    .replace(/\bBearer[ \t]+[^\s"',;]+/gi, 'Bearer [REDACTED]')
    .replace(
      /("(?:token|accessToken|refreshToken|password|currentPassword|newPassword|totpCode|totpSecret|privateKey)"\s*:\s*)"(?:[^"\\]|\\.)*(?:"|$)/gi,
      '$1"[REDACTED]"'
    )
    .replace(/([?&#](?:token|ticket|code|access_token|refresh_token|password)=)[^&\s"'#]*/gi, '$1[REDACTED]');
}

module.exports = { diagnosticText };
