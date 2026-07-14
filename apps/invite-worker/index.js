// apps/invite-worker/index.js
const { Pool } = require('pg');
const { PostgresInviteRepo } = require('@game-portal/data'); // Your workspace package

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const inviteRepo = new PostgresInviteRepo(pool);

const BATCH_SIZE = 50;
const POLL_INTERVAL_MS = 1000; // Poll every 1 second

async function startWorkerLoop() {
  console.log('Invite processing worker initialized and polling...');
  
  while (true) {
    try {
      // 1. Fetch pending events (uses the FOR UPDATE SKIP LOCKED query)
      const pendingEvents = await inviteRepo.getPendingAcceptanceEvents(BATCH_SIZE);
      
      if (pendingEvents.length === 0) {
        // No work to do? Sleep for a bit before checking again
        await new Promise(res => setTimeout(res, POLL_INTERVAL_MS));
        continue;
      }

      console.log(`Processing a batch of ${pendingEvents.length} events...`);

      // 2. Process each event in the batch
      for (const event of pendingEvents) {
        // e.g., run domain logic like creating friendship links, granting game access, etc.
        await handleAcceptanceLogic(event);
        
        // 3. Mark it processed so it clears out of the queue
        await inviteRepo.markAcceptanceProcessed(event.id);
      }
      
    } catch (error) {
      console.error('Error down inside worker loop:', error);
      // Wait briefly on error to prevent rapid-fire crashing loops
      await new Promise(res => setTimeout(res, 2000));
    }
  }
}

async function handleAcceptanceLogic(event) {
  // Your business logic here:
  // Because of the aliasing, you can read: event.invite_code, event.invite_type, etc.
}

startWorkerLoop();