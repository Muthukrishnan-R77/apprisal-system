const fs = require('fs');
const path = require('path');

const src = 'C:/Users/muthu/.gemini/antigravity/brain/85657345-b4fa-401b-b6d9-9c4d1f8a3f90/.user_uploaded/media_1794558228984_20196751.png';
const buf = fs.readFileSync(src);
fs.writeFileSync('public/tvs-logo.png', buf);
fs.writeFileSync('public/logo.png', buf);

const b64 = buf.toString('base64');
const dataUri = 'data:image/png;base64,' + b64;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="TVS Sensing Solutions Logo">
  <image width="200" height="200" href="${dataUri}" xlink:href="${dataUri}" preserveAspectRatio="xMidYMid meet" />
</svg>`;

fs.writeFileSync('public/logo.svg', svg);
console.log('Successfully updated tvs-logo.png, logo.png, and logo.svg with exact uploaded image!');

