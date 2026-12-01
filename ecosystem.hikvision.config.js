// Iniciar na máquina que alcança os terminais da fábrica.
module.exports = {
  apps: [{
    name: "pontalti-coletor-ponto",
    cwd: __dirname,
    script: "node_modules/ts-node/dist/bin.js",
    args: "src/tasks/hikvision/sync.ts",
    instances: 1,
    autorestart: true,
    stop_exit_codes: [0],
    exp_backoff_restart_delay: 1000,
    time: true
  }]
};
