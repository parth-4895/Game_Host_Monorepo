import { supabase } from "../db/supabaseclient";

export async function tokenValidator(token){
  if(!token){
    return {valid:false};
  }

  const {data:{user}, error} = await supabase.auth.getUser(token);

  if(error||!user){
    return {valid:false};
  }

  return {valid:true, userId: user.id};
}