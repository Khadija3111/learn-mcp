-- 008_hnsw_index.sql
-- Step 8: HNSW index on policy_passages embedding column
-- Applied to BOTH Neon databases (shared and enterprise)
-- Connector role: step06_connector (NO BYPASSRLS)

-- Create HNSW index on policy_passages embedding column
-- HNSW provides approximate nearest neighbor search with high recall
-- m=16 (max connections per layer), ef_construction=64 (build-time search width)
-- These are reasonable defaults for a small dataset
CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- Comment explaining the index
COMMENT ON INDEX idx_policy_passages_embedding_hnsw IS
  'HNSW index for cosine similarity search on policy_passages embedding column';
COMMENT ON TABLE public.policy_passages IS
  'Policy passages with embeddings; RLS enforced via org_id = current_setting(''app.tenant_id'', true) with FORCE ROW LEVEL SECURITY';

-- Verify index is usable
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'policy_passages' AND indexname = 'idx_policy_passages_embedding_hnsw';