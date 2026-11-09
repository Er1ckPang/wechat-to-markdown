import http from 'node:http';

const host = `127.0.0.1:${process.env.WX2MD_PORT || 17881}`;
const request = http.get({ socketPath: '/app/data/admin.sock', path: '/health', headers: { host } }, response => {
  response.resume();
  if (response.statusCode !== 200) process.exitCode = 1;
});
request.setTimeout(2500, () => request.destroy(new Error('Health check timeout')));
request.on('error', () => { process.exitCode = 1; });
