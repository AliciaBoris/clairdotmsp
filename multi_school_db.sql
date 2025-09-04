CREATE TABLE schools (
  id INT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(100),
  email VARCHAR(100) UNIQUE,
  password TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE students (
  id INT PRIMARY KEY AUTO_INCREMENT,
  school_id INT,
  name VARCHAR(100),
  gender ENUM('M', 'F'),
  class VARCHAR(50),
  dob DATE,
  guardian_contact VARCHAR(100),
  FOREIGN KEY (school_id) REFERENCES schools(id)
);
