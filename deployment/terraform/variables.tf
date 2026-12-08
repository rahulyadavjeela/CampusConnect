variable "aws_region" {
  description = "AWS region containing the existing CampusConnect server"
  type        = string
  default     = "ap-south-1"
}

variable "instance_id" {
  description = "Existing CampusConnect EC2 instance ID"
  type        = string
  default     = "i-038af585aafa066f0"
}
