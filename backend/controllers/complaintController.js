const Complaint = require("../models/Complaint");
const cloudinary = require("../config/cloudinary");
const Bin = require("../models/Bin");
const Truck = require("../models/Truck");
const mongoose = require("mongoose");
const CollectionRequest = require("../models/CollectionRequest");
const { runRouteOptimization } = require("./routeController");

const haversineDistance = (latitude1, longitude1, latitude2, longitude2) => {
  const earthRadiusKm = 6371;
  const toRadians = (value) => (value * Math.PI) / 180;
  const latitudeDifference = toRadians(latitude2 - latitude1);
  const longitudeDifference = toRadians(longitude2 - longitude1);
  const latitude1Radians = toRadians(latitude1);
  const latitude2Radians = toRadians(latitude2);

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(latitude1Radians) *
      Math.cos(latitude2Radians) *
      Math.sin(longitudeDifference / 2) ** 2;

  return 2 * earthRadiusKm * Math.asin(Math.sqrt(a));
};

const findNearestAvailableTruck = async (bin) => {
  const trucks = await Truck.find({
    status: "AVAILABLE",
    assignmentStatus: "NOT_ASSIGNED",
  }).populate("depotId");

  return trucks
    .filter(
      (truck) =>
        Number.isFinite(truck.depotId?.latitude) &&
        Number.isFinite(truck.depotId?.longitude)
    )
    .map((truck) => ({
      truck,
      distance: haversineDistance(
        bin.latitude,
        bin.longitude,
        truck.depotId.latitude,
        truck.depotId.longitude
      ),
    }))
    .sort((first, second) => first.distance - second.distance)[0]?.truck;
};

// ================= CREATE COMPLAINT =================

const createComplaint = async (req, res) => {
  try {
    const {
      customerId,
      location,
      binId,
      description,
    } = req.body;

    // Check required fields
    if (!customerId || !location || !description) {
      return res.status(400).json({
        message: "Customer ID, location and description are required",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(400).json({
        message: "Invalid customer ID",
      });
    }

    let mediaUrl = "";
    let mediaType = "";

    // ================= UPLOAD MEDIA =================

    if (req.file) {

      mediaType = req.file.mimetype.startsWith("image/")
        ? "image"
        : "video";

      const result = await new Promise((resolve, reject) => {

        const uploadStream = cloudinary.uploader.upload_stream(
          {
            resource_type: "auto",
            folder: "city-bin-complaints",
          },

          (error, result) => {
            if (error) {
              reject(error);
            } else {
              resolve(result);
            }
          }
        );

        uploadStream.end(req.file.buffer);
      });

      mediaUrl = result.secure_url;
    }

    // ================= CREATE COMPLAINT =================

    let complaintBin = null;

    if (binId) {
      try {
        let bin = await Bin.findOne({ binId });

        if (!bin && typeof binId === "string" && binId.match(/^[a-f\d]{24}$/i)) {
          bin = await Bin.findById(binId);
        }

        if (bin) {
          complaintBin = bin;
        }
      } catch (assignmentError) {
        console.error(
          "COMPLAINT ASSIGNMENT ERROR: complaint will remain pending",
          assignmentError
        );
      }
    }

    const complaint = await Complaint.create({
      customerId,
      location,
      binId,
      description,
      mediaUrl,
      mediaType,
      status: "Pending",
    });

    if (complaintBin) {
      const existingRequest = await CollectionRequest.findOne({
        binId: complaintBin._id,
        status: { $in: ["NOT_ASSIGNED", "PENDING", "ASSIGNED"] },
      });

      if (!existingRequest) {
        await CollectionRequest.create({
          binId: complaintBin._id,
          priority: "CRITICAL",
          levelAtRequest: Math.max(Number(complaintBin.level) || 0, 100),
          complaintId: complaint._id,
          status: "NOT_ASSIGNED",
        });

        try {
          await runRouteOptimization();
        } catch (optimizationError) {
          console.error(
            "COMPLAINT ROUTE OPTIMIZATION ERROR:",
            optimizationError.message
          );
        }
      } else if (existingRequest.complaintId?.toString() !== complaint._id.toString()) {
        existingRequest.complaintId = complaint._id;
        await existingRequest.save();

        if (existingRequest.status === "ASSIGNED") {
          await Complaint.findByIdAndUpdate(complaint._id, {
            $set: {
              status: "Assigned",
              assignedTruckId: existingRequest.assignedTruckId,
              assignedRouteId: existingRequest.assignedRouteId,
              assignedAt: new Date(),
            },
          });
        }
      }
    }

    res.status(201).json({
      message: "Complaint submitted successfully",
      complaint,
    });

  } catch (error) {

    console.log("COMPLAINT ERROR:", error);

    res.status(500).json({
      message: "Failed to submit complaint",
      error: error.message,
    });
  }
};

const getAllComplaints = async (req, res) => {
  try {
    const complaints = await Complaint
      .find({
        status: {
          $ne: "Resolved",
        },
      })
      .populate("customerId", "email")
      .sort({ createdAt: -1 });

    res.status(200).json({
      complaints,
    });

  } catch (error) {
    console.log("GET COMPLAINTS ERROR:", error);

    res.status(500).json({
      message: "Failed to fetch complaints",
      error: error.message,
    });
  }
};


// ================= GET CUSTOMER COMPLAINTS =================
// Customer dashboard
// Customer can see ALL their complaints,
// including Resolved complaints

const getCustomerComplaints = async (req, res) => {
  try {
    const { customerId } = req.params;

    const complaints = await Complaint
      .find({
        customerId: customerId,
      })
      .sort({ createdAt: -1 });

    res.status(200).json({
      complaints,
    });

  } catch (error) {
    console.log(
      "GET CUSTOMER COMPLAINTS ERROR:",
      error
    );

    res.status(500).json({
      message: "Failed to fetch customer complaints",
      error: error.message,
    });
  }
};

const getAssignedComplaints = async (req, res) => {
  try {
    const truck = await Truck.findOne({ userId: req.user.userId });

    if (!truck) {
      return res.status(404).json({ message: "Truck not found" });
    }

    const complaints = await Complaint.find({
      assignedTruckId: truck._id,
      status: { $ne: "Resolved" },
    })
      .populate("customerId", "email")
      .sort({ createdAt: -1 });

    return res.status(200).json({ complaints });
  } catch (error) {
    console.error("GET ASSIGNED COMPLAINTS ERROR:", error);
    return res.status(500).json({
      message: "Failed to fetch assigned complaints",
      error: error.message,
    });
  }
};


// ================= UPDATE COMPLAINT STATUS =================

const updateComplaintStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const normalizedStatus =
      status === "Collected" ? "Resolved" : status;

    const allowedStatuses = [
      "Pending",
      "Assigned",
      "In Progress",
      "Resolved",
    ];

    // Check valid status
    if (!allowedStatuses.includes(normalizedStatus)) {
      return res.status(400).json({
        message: "Invalid status",
      });
    }

    // Update complaint
    const complaint = await Complaint.findByIdAndUpdate(
      id,
      {
        status: normalizedStatus,
      },
      {
        returnDocument: "after",
      }
    );

    // Complaint not found
    if (!complaint) {
      return res.status(404).json({
        message: "Complaint not found",
      });
    }

    if (normalizedStatus === "Resolved" && complaint.assignedTruckId) {
      await Truck.findByIdAndUpdate(complaint.assignedTruckId, {
        $set: { assignmentStatus: "NOT_ASSIGNED" },
      });
    }

    res.status(200).json({
      message: "Complaint status updated successfully",
      complaint,
    });

  } catch (error) {
    console.log(
      "STATUS UPDATE ERROR:",
      error
    );

    res.status(500).json({
      message: "Failed to update complaint status",
      error: error.message,
    });
  }
};

const collectComplaint = async (req, res) => {
  try {
    const complaint = await Complaint.findById(req.params.id);

    if (!complaint) {
      return res.status(404).json({ message: "Complaint not found" });
    }

    if (complaint.assignedTruckId && req.user?.userId) {
      const truck = await Truck.findOne({
        _id: complaint.assignedTruckId,
        userId: req.user.userId,
      });

      if (!truck) {
        return res.status(403).json({
          message: "Only the assigned truck can collect this complaint",
        });
      }
    }

    complaint.status = "Resolved";
    await complaint.save();

    if (complaint.assignedTruckId) {
      await Truck.findByIdAndUpdate(complaint.assignedTruckId, {
        $set: { assignmentStatus: "NOT_ASSIGNED" },
      });
    }

    return res.status(200).json({
      message: "Complaint collected and resolved successfully",
      complaint,
    });
  } catch (error) {
    console.error("COLLECT COMPLAINT ERROR:", error);
    return res.status(500).json({
      message: "Failed to collect complaint",
      error: error.message,
    });
  }
};


module.exports = {
  createComplaint,
  getAllComplaints,
  getCustomerComplaints,
  getAssignedComplaints,
  updateComplaintStatus,
  collectComplaint,
};