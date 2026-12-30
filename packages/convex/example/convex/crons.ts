import { cronJobs } from "convex/server";
import { internal } from "./_generated/api.js";

const crons = cronJobs();
crons.interval("remove pictures no proof names", { hours: 6 }, internal.pictures.sweep, {});
export default crons;
