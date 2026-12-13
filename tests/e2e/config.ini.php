; <?php exit; ?> DO NOT REMOVE THIS LINE
; The test Matomo's config. The [SMSTunnelProvider] section points the plugin at the local stand-in.
[database]
host = "127.0.0.1"
username = "matomo"
password = "local-test-only"
dbname = "matomo"
tables_prefix = "matomo_"
charset = "utf8mb4"

[General]
salt = "0123456789abcdef0123456789abcdef"
trusted_hosts[] = "127.0.0.1:18931"
trusted_hosts[] = "127.0.0.1"
enable_update_communication = 0

[SMSTunnelProvider]
api_base_url = "http://127.0.0.1:8080"
