const express = require("express");

const {
  createComplaint,
  getAllComplaints,
  getCustomerComplaints,
  getAssignedComplaints,
  updateComplaintStatus,
  collectComplaint,
} = require("../controllers/complaintController");

const upload = require("../middleware/upload");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();


// Customer submits complaint
// Photo/video is optional
router.post(
  "/",
  upload.single("media"),
  createComplaint
);


// Admin gets active complaints
router.get(
  "/",
  getAllComplaints
);


// Customer gets their complaints
router.get(
  "/customer/:customerId",
  getCustomerComplaints
);

router.get(
  "/assigned",
  authMiddleware,
  getAssignedComplaints
);


// Admin updates complaint status
router.put(
  "/:id/status",
  updateComplaintStatus
);

router.post(
  "/:id/collect",
  authMiddleware,
  collectComplaint
);


module.exports = router;