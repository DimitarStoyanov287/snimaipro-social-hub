import pytest

from worker.drive import DriveClient, is_media_name
from worker.errors import JobError


class FakeList:
    def __init__(self, pages): self.pages = pages; self.i = 0
    def execute(self, num_retries=0):
        p = self.pages[self.i]; self.i += 1
        if isinstance(p, Exception): raise p
        return p


class FakeFiles:
    def __init__(self, pages): self.pages = FakeList(pages); self.kwargs = []
    def list(self, **kw): self.kwargs.append(kw); return self.pages


class FakeService:
    def __init__(self, pages): self.f = FakeFiles(pages)
    def files(self): return self.f


def test_extensions():
    assert is_media_name("A.MOV") and is_media_name("x.mxf") and is_media_name("v.m4a")
    assert not is_media_name("notes.txt") and not is_media_name("noext")


def test_list_filters_and_pages():
    pages = [
        {"files": [{"id": "1", "name": "a.mp4", "size": "10"}, {"id": "2", "name": "b.pdf"}], "nextPageToken": "t"},
        {"files": [{"id": "3", "name": "c.WAV"}]},
    ]
    svc = FakeService(pages)
    out = DriveClient(service=svc).list_media("FOLDER")
    assert [f.id for f in out] == ["1", "3"] and out[0].size == 10
    kw = svc.f.kwargs[0]
    assert kw["supportsAllDrives"] and kw["includeItemsFromAllDrives"] and "FOLDER" in kw["q"]


def test_folder_not_shared_is_readable_error():
    from googleapiclient.errors import HttpError
    import httplib2

    err = HttpError(httplib2.Response({"status": 404}), b"{}")
    with pytest.raises(JobError) as e:
        DriveClient(service=FakeService([err])).list_media("F")
    assert "service account" in e.value.message
