import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyClnxEmmDZtxoR3b-pMSH4lBt3R8Nw381A",
  authDomain: "pligt-app-48ebb.firebaseapp.com",
  projectId: "pligt-app-48ebb",
  storageBucket: "pligt-app-48ebb.firebasestorage.app",
  messagingSenderId: "485852593936",
  appId: "1:485852593936:web:aef076e2572f4303736f95"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
