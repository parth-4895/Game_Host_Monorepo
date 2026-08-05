import express from 'express'
import {login, signup, verify} from '../dev/authController.js'
const Router= express.Router();

Router.post('/dev/login', login);
Router.post('/dev/signup', signup);
Router.post('/dev/verify', verify);

module.exports={Router};