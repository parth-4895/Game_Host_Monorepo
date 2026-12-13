import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { requireRole } from "../middleware/auth.js";

const respond = (res,e) => res.status(e.status??500).json({code:e.code??'RELEASE_ERROR'});
const run = fn => async(req,res)=>{try{res.json(await fn(req));}catch(e){respond(res,e);}};
export function createInternalReleaseRouter({releaseService,token}) {
  if(!token || token.length<32)throw new Error('RELEASE_INTERNAL_TOKEN must contain at least 32 characters');
  const router=Router();
  router.use((req,res,next)=>{
    const actual=Buffer.from(req.headers.authorization??''),expected=Buffer.from(`Bearer ${token}`);
    if(actual.length!==expected.length || !timingSafeEqual(actual,expected))return res.status(401).json({code:'UNAUTHORIZED'});
    next();
  });
  router.get('/published/:gameId',run(req=>releaseService.getPublished(req.params.gameId)));
  router.get('/pinned/:id',run(req=>releaseService.getPinned(req.params.id)));
  router.get('/version/:gameId/:version',run(req=>releaseService.getVersion(req.params.gameId,req.params.version)));
  router.post('/pin',run(req=>releaseService.pinRelease(req.body.id,req.body.kind,req.body.referenceId,req.body.expiresAt??null)));
  router.post('/unpin',run(async req=>{await releaseService.releaseReference(req.body.kind,req.body.id);return {ok:true};}));
  return router;
}
export function createReleaseAdminRouter({releaseService,authMiddleware}) {
  const router=Router();router.use(authMiddleware,requireRole('admin'));
  router.post('/:id/publish',run(req=>releaseService.publish(req.params.id).then(r=>({releaseId:r.id}))));
  router.post('/:id/disable',run(req=>releaseService.disable(req.params.id).then(r=>({releaseId:r.id}))));
  router.post('/:id/rollback-protection',run(req=>{
    if(typeof req.body.protected!=='boolean')throw Object.assign(new Error('Expected boolean'),{status:400});
    return releaseService.setRollback(req.params.id,req.body.protected).then(r=>({releaseId:r.id,protected:r.rollbackProtected}));
  }));
  router.post('/sdk/deprecations',run(req=>releaseService.announceDeprecation(req.body)));
  return router;
}
