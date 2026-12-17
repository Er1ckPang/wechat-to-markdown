import http from 'node:http';

const host = `127.0.0.1:${process.env.WX2MD_PORT || 17881}`;
const request = http.get({ socketPath: '/app/data/admin.sock', path: '/health', headers: { host } }, response => {
  response.resume();
  if (response.statusCode !== 200) process.exitCode = 1;
});
request.setTimeout(2500, () => request.destroy(new Error('Health check timeout')));
request.on('error', () => { process.exitCode = 1; });

if (process.env.WX2MD_LAN === '1') {
  const lan = http.get('http://'+host+'/api/session', response => {
    response.resume();
    // Even a healthy server must not disclose an API token before login.
    if (response.statusCode !== 401) process.exitCode = 1;
  });
  lan.setTimeout(2500, () => lan.destroy(new Error('LAN check timeout')));
  lan.on('error', () => { process.exitCode = 1; });
}
