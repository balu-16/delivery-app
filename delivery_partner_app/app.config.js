const fs = require('node:fs');

module.exports = ({ config }) => {
  const firebase = process.env.GOOGLE_SERVICES_JSON;
  if (firebase && !fs.existsSync(firebase)) throw new Error('GOOGLE_SERVICES_JSON points to a missing file.');
  const googleServicesFile = firebase || (fs.existsSync('./google-services.json') ? './google-services.json' : undefined);
  return { ...config, android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) } };
};
