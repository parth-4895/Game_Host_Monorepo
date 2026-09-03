import {createPool, PostgresCircleRepo, PostgresInviteRepo, PostgresFriendGraphRepo, PostgresUserRepo} from '@game-portal/data';
import 'dotenv';

export async function bootstrap(){
  const db = createPool(process.env)
}
