class JobError(Exception):
    """A failure with a message that is safe and readable to show in the web app (Bulgarian, no transcript text)."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message
