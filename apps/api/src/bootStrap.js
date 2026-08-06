import { SupabaseAuthAdapter } from "@game-portal/data";
import { createClient } from '@supabase/supabase-js';


export async function bootStrap(config) {
  //TODO so for the time being the function is not mounted with the db
  const supabasePublic = createClient(
    config.SUPABASE_URL,
    config.SUPABASE_PUBLISHABLE_KEY,
  );
  const supabaseAdmin = createClient(
    config.SUPABASE_URL,
    config.SUPABASE_SECRET_KEY,
  );

  const authAdaptor = new SupabaseAuthAdapter(supabaseAdmin);
  return { authAdaptor,supabaseAdmin,supabasePublic };// these would be added as the dependies for other functions
  
}
