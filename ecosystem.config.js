'use strict';

module.exports = {
  apps: [
    {
      name        : 'liquidation-engine',
      script      : 'server.js',
      instances   : 1,
      exec_mode   : 'fork',
      watch       : false,
      autorestart : true,
      max_restarts: 10,
      restart_delay: 5000,

      // Logging
      out_file    : './logs/out.log',
      error_file  : './logs/err.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs  : true,

      // Env
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name        : '1m-monitoring-btcusdt',
      script      : '1m_monitoring-btcusdt.js',
      instances   : 1,
      exec_mode   : 'fork',
      watch       : false,
      autorestart : true,
      max_restarts: 10,
      restart_delay: 5000,
      out_file    : './logs/1m-monitoring-btcusdt-out.log',
      error_file  : './logs/1m-monitoring-btcusdt-err.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs  : true,
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name        : '1m-monitoring-xauusdt',
      script      : '1m_monitoring-xauusdt.js',
      instances   : 1,
      exec_mode   : 'fork',
      watch       : false,
      autorestart : true,
      max_restarts: 10,
      restart_delay: 5000,
      out_file    : './logs/1m-monitoring-xauusdt-out.log',
      error_file  : './logs/1m-monitoring-xauusdt-err.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs  : true,
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name        : 'xau_scalping',
      script      : 'xau_scalping.js',
      instances   : 1,
      exec_mode   : 'fork',
      watch       : false,
      autorestart : true,
      max_restarts: 10,
      restart_delay: 5000,
      out_file    : './logs/xau_scalping-out.log',
      error_file  : './logs/xau_scalping-err.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs  : true,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
