use std::fmt;

/// Invalid exchange data. `issues` lists every problem found, not just the
/// first one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExchangeError {
    pub message: String,
    pub issues: Vec<String>,
}

impl ExchangeError {
    pub(crate) fn new(message: impl Into<String>, issues: Vec<String>) -> Self {
        Self {
            message: message.into(),
            issues,
        }
    }
}

impl fmt::Display for ExchangeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)?;
        for issue in &self.issues {
            write!(f, "\n- {issue}")?;
        }
        Ok(())
    }
}

impl std::error::Error for ExchangeError {}
