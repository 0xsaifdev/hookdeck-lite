-- Runs inside the local Compose PostgreSQL container, including on existing volumes.
SELECT 'CREATE DATABASE hookdeck_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'hookdeck_test')
\gexec
