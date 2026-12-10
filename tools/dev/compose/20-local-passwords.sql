-- LOCAL DEVELOPMENT ONLY (docker-compose). Fixed, non-secret credentials documented in
-- .env.example (S01-DR-034). Never used outside the local stack.
ALTER ROLE pos_migrator PASSWORD 'pos_migrator_local';
ALTER ROLE pos_app PASSWORD 'pos_app_local';
ALTER ROLE pos_kernel PASSWORD 'pos_kernel_local';
ALTER ROLE pos_analytics_ro PASSWORD 'pos_analytics_ro_local';
ALTER ROLE pos_qa_readonly PASSWORD 'pos_qa_readonly_local';
GRANT ALL ON DATABASE procedureos TO pos_migrator;
