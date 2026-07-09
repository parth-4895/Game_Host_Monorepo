import {Router} from "express";
import { tokenValidator } from "../../auth/tokenValidator";
import { getPlayerProfile } from "../../services/userService";
import { getEnergyStatus } from "../../services/energyService";

const router = Router();

// TODO --> Check the error message consistency

router.get("/getUser", tokenValidator, async (req,res)=>{
  try {
    const userId = req.userId;
    const user = await getPlayerProfile(userId);
    if(!user){
      return res.status(404).json({ error: 'Profile not found' });
    }
    return res.json(user);
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
})

router.get("/getEnergy", tokenValidator, async (req,res)=>{
  try {
    const userId = req.userId;
    const energy = await getEnergyStatus(userId);
    if(!energy){
      return res.status(404).json({ error: 'Energy status not found' });
    }
    return res.json(energy);
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
})

export default router;