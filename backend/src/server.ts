import { app } from "./app.js";

const Port:number = Number(process.env.PORT) || 3000;

app.listen(Port, ()=> {
    console.log(`listening on port : ${Port}`)
})
