// apps/server/src/db/supabaseClient.js
import { createClient } from '@supabase/supabase-js';
import { config } from '../config/index.js';
import dotenv from "dotenv";

dotenv.config();

// Use the SERVICE_ROLE_KEY because this is a trusted, authoritative backend server.
export const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
        persistSession: false,
        autoRefreshToken: false
    }
});