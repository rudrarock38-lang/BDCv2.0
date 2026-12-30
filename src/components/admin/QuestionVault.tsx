import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../../api/client';
import { Question, QuestionFile, QuestionFolder, Subject } from '../../types';
import {
  syncVaultFolderToFirestore,
  syncVaultFileToFirestore,
  syncQuestionsAndExamToFirestore,
  deleteVaultItemFromFirestore,
} from '../../lib/firestoreSync';
import {
  Folder,
  FolderOpen,
  FolderPlus,
  FileText,
  FilePlus,
  Upload,
  Search,
  Eye,
  EyeOff,
  Edit2,
  Trash2,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Copy,
  Download,
  CheckCircle2,
  AlertCircle,
  X,
  Plus,
  FolderInput,
  SlidersHorizontal,
  CheckSquare,
  Square,
  Save,
} from 'lucide-react';

interface QuestionVaultProps {
  onNavigateToUpload?: (folderId?: string, fileId?: string) => void;
}

const FOLDER_COLORS = [
  { id: 'indigo', label: 'Indigo', dot: 'bg-indigo-500' },
  { id: 'emerald', label: 'Emerald', dot: 'bg-emerald-500' },
  { id: 'amber', label: 'Amber', dot: 'bg-amber-500' },
  { id: 'blue', label: 'Blue', dot: 'bg-blue-500' },
  { id: 'purple', label: 'Purple', dot: 'bg-purple-500' },
  { id: 'rose', label: 'Rose', dot: 'bg-rose-500' },
  { id: 'slate', label: 'Slate', dot: 'bg-slate-500' },
];

export const QuestionVault: React.FC<QuestionVaultProps> = ({ onNavigateToUpload }) => {
  const [folders, setFolders] = useState<QuestionFolder[]>([]);
  const [files, setFiles] = useState<QuestionFile[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'published' | 'hidden'>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Open File Detail & Arrangement State
  const [activeFile, setActiveFile] = useState<QuestionFile | null>(null);
  const [fileQuestions, setFileQuestions] = useState<Question[]>([]);
  const [loadingFileDetail, setLoadingFileDetail] = useState<boolean>(false);
  const [fileSearchTerm, setFileSearchTerm] = useState<string>('');
  const [fileSubjectFilter, setFileSubjectFilter] = useState<string>('all');
  const [fileDiffFilter, setFileDiffFilter] = useState<string>('all');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [orderDirty, setOrderDirty] = useState<boolean>(false);
  const [savingOrder, setSavingOrder] = useState<boolean>(false);
  const [togglingFileId, setTogglingFileId] = useState<string | null>(null);

  // Folder Modal
  const [showFolderModal, setShowFolderModal] = useState<boolean>(false);
  const [editingFolder, setEditingFolder] = useState<QuestionFolder | null>(null);
  const [folderNameInput, setFolderNameInput] = useState<string>('');
  const [folderDescInput, setFolderDescInput] = useState<string>('');
  const [folderColorInput, setFolderColorInput] = useState<string>('indigo');
  const [savingFolder, setSavingFolder] = useState<boolean>(false);

  // File Create / Edit / Publish Settings Modal
  const [showFileModal, setShowFileModal] = useState<boolean>(false);
  const [editingFile, setEditingFile] = useState<QuestionFile | null>(null);
  const [publishAfterSave, setPublishAfterSave] = useState<boolean>(false);
  const [fileNameInput, setFileNameInput] = useState<string>('');
  const [fileFolderInput, setFileFolderInput] = useState<string>('');
  const [fileExamNameInput, setFileExamNameInput] = useState<string>('');
  const [fileYearInput, setFileYearInput] = useState<string>('');
  const [fileShiftInput, setFileShiftInput] = useState<string>('');
  const [fileDescInput, setFileDescInput] = useState<string>('');
  const [fileDurationInput, setFileDurationInput] = useState<number>(60);
  const [filePosMarksInput, setFilePosMarksInput] = useState<number>(2);
  const [fileNegMarksInput, setFileNegMarksInput] = useState<number>(0.5);
  const [fileLangInput, setFileLangInput] = useState<string>('bilingual');
  const [savingFile, setSavingFile] = useState<boolean>(false);

  // Move / Copy Selected Questions Modal
  const [transferMode, setTransferMode] = useState<'move' | 'copy' | null>(null);
  const [targetTransferFileId, setTargetTransferFileId] = useState<string>('');
  const [transferring, setTransferring] = useState<boolean>(false);

  // Add from Question Bank Modal
  const [showBankPicker, setShowBankPicker] = useState<boolean>(false);
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [loadingBank, setLoadingBank] = useState<boolean>(false);
  const [bankSearch, setBankSearch] = useState<string>('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState<string>('all');
  const [bankPickedIds, setBankPickedIds] = useState<string[]>([]);
  const [addingFromBank, setAddingFromBank] = useState<boolean>(false);

  // Delete Confirmations
  const [folderToDelete, setFolderToDelete] = useState<QuestionFolder | null>(null);
  const [fileToDelete, setFileToDelete] = useState<QuestionFile | null>(null);
  const [deleteOrphanQuestions, setDeleteOrphanQuestions] = useState<boolean>(false);

  useEffect(() => {
    loadVaultData();
    const handleCloudHydrated = () => {
      void loadVaultData();
    };
    window.addEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    };
  }, []);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  };

  const loadVaultData = async () => {
    setLoading(true);
    try {
      const [folderList, fileList, subjectList] = await Promise.all([
        api.getVaultFolders(),
        api.getVaultFiles(),
        api.getSubjects(),
      ]);
      setFolders(Array.isArray(folderList) ? folderList : []);
      setFiles(Array.isArray(fileList) ? fileList : []);
      setSubjects(Array.isArray(subjectList) ? subjectList : []);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to load Question Vault.');
    } finally {
      setLoading(false);
    }
  };

  const openFileDetail = async (fileId: string) => {
    setLoadingFileDetail(true);
    setSelectedQuestionIds([]);
    setFileSearchTerm('');
    setFileSubjectFilter('all');
    setFileDiffFilter('all');
    setOrderDirty(false);
    try {
      const res = await api.getVaultFileDetail(fileId);
      setActiveFile(res.file);
      setFileQuestions(Array.isArray(res.questions) ? res.questions : []);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to open question file.');
    } finally {
      setLoadingFileDetail(false);
    }
  };

  const availableYears = useMemo(() => {
    const yrs = new Set<string>();
    files.forEach((f) => {
      if (f.pyq_year && String(f.pyq_year).trim()) {
        yrs.add(String(f.pyq_year).trim());
      }
    });
    return Array.from(yrs).sort((a, b) => b.localeCompare(a));
  }, [files]);

  const filteredFiles = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return files.filter((f) => {
      if (selectedFolderId !== 'all' && f.folder_id !== selectedFolderId && f.parent_folder_id !== selectedFolderId) {
        return false;
      }
      const isLive = Boolean(f.is_published_to_students);
      if (visibilityFilter === 'published' && !isLive) return false;
      if (visibilityFilter === 'hidden' && isLive) return false;
      if (yearFilter !== 'all' && String(f.pyq_year || '') !== yearFilter) return false;
      if (term) {
        const hay = `${f.name} ${f.exam_name || ''} ${f.original_filename || ''} ${f.folder_name || ''} ${f.parent_folder_name || ''} ${f.pyq_year || ''} ${f.exam_date || ''} ${f.tier || ''} ${f.shift || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [files, selectedFolderId, visibilityFilter, yearFilter, searchTerm]);

  const filteredFileQuestions = useMemo(() => {
    const term = fileSearchTerm.trim().toLowerCase();
    return fileQuestions.filter((q) => {
      if (fileSubjectFilter !== 'all' && q.subject_id !== fileSubjectFilter) return false;
      if (fileDiffFilter !== 'all' && q.difficulty !== fileDiffFilter) return false;
      if (term) {
        const hay = `${q.question_en || ''} ${q.question_hi || ''} ${q.question_id_code || ''} ${q.subject_name || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [fileQuestions, fileSearchTerm, fileSubjectFilter, fileDiffFilter]);

  const totalLiveFiles = useMemo(() => files.filter((f) => Boolean(f.is_published_to_students)).length, [files]);
  const totalVaultQuestions = useMemo(
    () => files.reduce((acc, f) => acc + Number(f.question_count || 0), 0),
    [files]
  );

  // ---------------- FOLDER HANDLERS ----------------
  const openCreateFolderModal = () => {
    setEditingFolder(null);
    setFolderNameInput('');
    setFolderDescInput('');
    setFolderColorInput('indigo');
    setShowFolderModal(true);
  };

  const openEditFolderModal = (folder: QuestionFolder) => {
    setEditingFolder(folder);
    setFolderNameInput(folder.name);
    setFolderDescInput(folder.description || '');
    setFolderColorInput(folder.color || 'indigo');
    setShowFolderModal(true);
  };

  const handleSaveFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderNameInput.trim()) return;
    setSavingFolder(true);
    try {
      let saved: QuestionFolder;
      if (editingFolder) {
        saved = await api.updateVaultFolder(editingFolder.id, {
          name: folderNameInput.trim(),
          description: folderDescInput.trim(),
          color: folderColorInput,
        });
        showNotice('success', `Folder renamed to "${saved.name}".`);
      } else {
        saved = await api.createVaultFolder({
          name: folderNameInput.trim(),
          description: folderDescInput.trim(),
          color: folderColorInput,
        });
        setSelectedFolderId(saved.id);
        showNotice('success', `Folder "${saved.name}" created.`);
      }
      await syncVaultFolderToFirestore(saved);
      setShowFolderModal(false);
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save folder.');
    } finally {
      setSavingFolder(false);
    }
  };

  const handleDeleteFolder = async () => {
    if (!folderToDelete) return;
    try {
      await api.deleteVaultFolder(folderToDelete.id);
      await deleteVaultItemFromFirestore('question_folders', folderToDelete.id);
      if (selectedFolderId === folderToDelete.id) {
        setSelectedFolderId('all');
      }
      showNotice('success', `Folder "${folderToDelete.name}" deleted and its files moved to General Uploads.`);
      setFolderToDelete(null);
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to delete folder.');
    }
  };

  // ---------------- FILE HANDLERS ----------------
  const openCreateFileModal = () => {
    setEditingFile(null);
    setPublishAfterSave(false);
    setFileNameInput('');
    setFileFolderInput(
      selectedFolderId !== 'all' ? selectedFolderId : folders[0]?.id || 'fld_general'
    );
    setFileExamNameInput('');
    setFileYearInput('');
    setFileShiftInput('');
    setFileDescInput('');
    setFileDurationInput(60);
    setFilePosMarksInput(2);
    setFileNegMarksInput(0.5);
    setFileLangInput('bilingual');
    setShowFileModal(true);
  };

  const openEditFileModal = (file: QuestionFile, andPublish: boolean = false) => {
    setEditingFile(file);
    setPublishAfterSave(andPublish);
    setFileNameInput(file.name);
    setFileFolderInput(file.folder_id);
    setFileExamNameInput(file.exam_name || '');
    setFileYearInput(file.pyq_year || '');
    setFileShiftInput(file.shift || '');
    setFileDescInput(file.description || '');
    setFileDurationInput(Number(file.duration_minutes || 60));
    setFilePosMarksInput(Number(file.positive_marks ?? 2));
    setFileNegMarksInput(Number(file.negative_marks ?? 0.5));
    setFileLangInput(file.language_mode || 'bilingual');
    setShowFileModal(true);
  };

  const handleSaveFileModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fileNameInput.trim()) return;
    setSavingFile(true);
    try {
      const payload = {
        folder_id: fileFolderInput || undefined,
        name: fileNameInput.trim(),
        exam_name: fileExamNameInput.trim() || undefined,
        pyq_year: fileYearInput.trim() || undefined,
        shift: fileShiftInput.trim() || undefined,
        description: fileDescInput.trim(),
        duration_minutes: Number(fileDurationInput) || 60,
        positive_marks: Number(filePosMarksInput) || 2,
        negative_marks: Number(fileNegMarksInput ?? 0),
        language_mode: fileLangInput,
      };

      if (editingFile) {
        const res = await api.updateVaultFile(editingFile.id, payload);
        let latestFile = res.file;
        let latestExam = res.exam;

        if (publishAfterSave && !editingFile.is_published_to_students) {
          const pubRes = await api.togglePublishVaultFile(editingFile.id, {
            publish: true,
            exam_name: payload.name,
            duration_minutes: payload.duration_minutes,
            positive_marks: payload.positive_marks,
            negative_marks: payload.negative_marks,
          });
          latestFile = pubRes.file;
          latestExam = pubRes.exam;
          showNotice('success', pubRes.message || `"${latestFile.name}" is now Live for Students.`);
        } else {
          showNotice('success', `Updated file "${latestFile.name}".`);
        }

        await syncVaultFileToFirestore(
          latestFile,
          Array.isArray(latestFile?.question_ids) ? latestFile.question_ids : undefined
        );
        if (latestExam) {
          await syncQuestionsAndExamToFirestore({
            exam: latestExam,
            questionIds: Array.isArray(latestExam?.question_ids) ? latestExam.question_ids : undefined,
          });
        }
        if (activeFile?.id === editingFile.id) {
          setActiveFile(latestFile);
        }
      } else {
        const res = await api.createVaultFile(payload);
        await syncVaultFolderToFirestore(res.folder);
        await syncVaultFileToFirestore(
          res.file,
          Array.isArray(res.file?.question_ids) ? res.file.question_ids : undefined
        );
        showNotice('success', `File "${res.file.name}" created in ${res.folder?.name || 'Vault'}.`);
      }

      setShowFileModal(false);
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save question file.');
    } finally {
      setSavingFile(false);
    }
  };

  const handleToggleStudentVisibility = async (file: QuestionFile) => {
    const nextPublish = !Boolean(file.is_published_to_students);
    setTogglingFileId(file.id);
    try {
      const res = await api.togglePublishVaultFile(file.id, { publish: nextPublish });
      await syncVaultFileToFirestore(
        res.file,
        Array.isArray(res.question_ids) ? res.question_ids : undefined
      );
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.exam,
          questions: Array.isArray(res.questions) ? res.questions : undefined,
          questionIds: Array.isArray(res.question_ids) ? res.question_ids : undefined,
        });
      }
      showNotice('success', res.message);
      if (activeFile?.id === file.id) {
        setActiveFile(res.file);
      }
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Could not update student visibility.');
    } finally {
      setTogglingFileId(null);
    }
  };

  const handleDuplicateFile = async (file: QuestionFile) => {
    try {
      const created = await api.duplicateVaultFile(file.id);
      await syncVaultFileToFirestore(
        created,
        Array.isArray(created?.question_ids) ? created.question_ids : undefined
      );
      showNotice('success', `Created duplicate "${created.name}".`);
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to duplicate file.');
    }
  };

  const handleDeleteFile = async () => {
    if (!fileToDelete) return;
    try {
      await api.deleteVaultFile(fileToDelete.id, deleteOrphanQuestions);
      await deleteVaultItemFromFirestore('question_files', fileToDelete.id);
      if (activeFile?.id === fileToDelete.id) {
        setActiveFile(null);
        setFileQuestions([]);
      }
      showNotice('success', `File "${fileToDelete.name}" deleted.`);
      setFileToDelete(null);
      setDeleteOrphanQuestions(false);
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to delete file.');
    }
  };

  const handleExportFileCSV = async (file: QuestionFile) => {
    try {
      const detail =
        activeFile?.id === file.id && fileQuestions.length > 0
          ? { file: activeFile, questions: fileQuestions }
          : await api.getVaultFileDetail(file.id);
      const qs: Question[] = detail.questions || [];
      if (qs.length === 0) {
        showNotice('error', 'This file has no questions to export yet.');
        return;
      }

      const headers = [
        'question_en',
        'question_hi',
        'option_a_en',
        'option_a_hi',
        'option_b_en',
        'option_b_hi',
        'option_c_en',
        'option_c_hi',
        'option_d_en',
        'option_d_hi',
        'correct_answer',
        'subject',
        'difficulty',
        'marks',
        'negative_marks',
        'explanation',
        'exam_category',
        'pyq_year',
      ];
      const csvEscape = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [
        headers.join(','),
        ...qs.map((q) =>
          [
            q.question_en,
            q.question_hi || '',
            q.option_a_en,
            q.option_a_hi || '',
            q.option_b_en,
            q.option_b_hi || '',
            q.option_c_en,
            q.option_c_hi || '',
            q.option_d_en,
            q.option_d_hi || '',
            q.correct_answer || 'A',
            q.subject_name || 'General Studies',
            q.difficulty || 'medium',
            q.marks ?? 1,
            q.negative_marks ?? 0.25,
            q.explanation || '',
            q.exam_category || file.exam_name || '',
            q.pyq_year || file.pyq_year || '',
          ]
            .map(csvEscape)
            .join(',')
        ),
      ].join('\n');

      const blob = new Blob([lines], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const safeName = file.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
      link.setAttribute('download', `${safeName}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      showNotice('error', err.message || 'CSV export failed.');
    }
  };

  // ---------------- IN-FILE QUESTION ARRANGEMENT ----------------
  const moveQuestionInOrder = (questionId: string, direction: 'up' | 'down') => {
    setFileQuestions((prev) => {
      const idx = prev.findIndex((q) => q.id === questionId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
    setOrderDirty(true);
  };

  const handleSaveQuestionOrder = async () => {
    if (!activeFile) return;
    setSavingOrder(true);
    try {
      const orderedIds = fileQuestions.map((q) => q.id);
      const res = await api.reorderVaultFileQuestions(activeFile.id, orderedIds);
      if (res.file) await syncVaultFileToFirestore(res.file, orderedIds);
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({ exam: res.exam, questionIds: orderedIds });
      }
      setOrderDirty(false);
      showNotice('success', 'Question order saved and synced.');
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save question order.');
    } finally {
      setSavingOrder(false);
    }
  };

  const handleRemoveSingleQuestion = async (questionId: string) => {
    if (!activeFile) return;
    try {
      const res = await api.removeQuestionFromVaultFile(activeFile.id, questionId);
      const remaining = fileQuestions.filter((q) => q.id !== questionId);
      const remainingIds = Array.isArray(res.question_ids) ? res.question_ids : remaining.map((q) => q.id);
      setFileQuestions(remaining);
      setSelectedQuestionIds((prev) => prev.filter((id) => id !== questionId));
      setActiveFile((prev) => (prev ? { ...prev, question_count: remaining.length } : prev));
      if (res.file) await syncVaultFileToFirestore(res.file, remainingIds);
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({ exam: res.exam, questionIds: remainingIds });
      }
      await loadVaultData();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to remove question from file.');
    }
  };

  const handleTransferQuestions = async () => {
    if (!activeFile || !transferMode || !targetTransferFileId || selectedQuestionIds.length === 0) return;
    setTransferring(true);
    try {
      const res = await api.transferVaultFileQuestions(activeFile.id, {
        target_file_id: targetTransferFileId,
        question_ids: selectedQuestionIds,
        mode: transferMode,
      });
      if (res?.source_file) {
        await syncVaultFileToFirestore(
          res.source_file,
          Array.isArray(res.source_question_ids) ? res.source_question_ids : undefined
        );
      }
      if (res?.target_file) {
        await syncVaultFileToFirestore(
          res.target_file,
          Array.isArray(res.target_question_ids) ? res.target_question_ids : undefined
        );
      }
      if (res?.source_exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.source_exam,
          questionIds: Array.isArray(res.source_question_ids) ? res.source_question_ids : undefined,
        });
      }
      if (res?.target_exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.target_exam,
          questionIds: Array.isArray(res.target_question_ids) ? res.target_question_ids : undefined,
        });
      }
      const destFile = files.find((f) => f.id === targetTransferFileId);
      showNotice(
        'success',
        `${selectedQuestionIds.length} question(s) ${transferMode === 'move' ? 'moved' : 'copied'} to "${destFile?.name || 'selected file'}".`
      );
      setTransferMode(null);
      setTargetTransferFileId('');
      setSelectedQuestionIds([]);
      await Promise.all([openFileDetail(activeFile.id), loadVaultData()]);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to transfer questions.');
    } finally {
      setTransferring(false);
    }
  };

  const openBankPickerModal = async () => {
    setShowBankPicker(true);
    setBankPickedIds([]);
    setBankSearch('');
    setBankSubjectFilter('all');
    setLoadingBank(true);
    try {
      const allQs = await api.getQuestions();
      setBankQuestions(Array.isArray(allQs) ? allQs : []);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to load Question Bank.');
    } finally {
      setLoadingBank(false);
    }
  };

  const filteredBankQuestions = useMemo(() => {
    const existingSet = new Set(fileQuestions.map((q) => q.id));
    const term = bankSearch.trim().toLowerCase();
    return bankQuestions.filter((q) => {
      if (existingSet.has(q.id)) return false;
      if (bankSubjectFilter !== 'all' && q.subject_id !== bankSubjectFilter) return false;
      if (term) {
        const hay = `${q.question_en || ''} ${q.question_hi || ''} ${q.exam_category || ''} ${q.pyq_year || ''} ${q.question_id_code || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [bankQuestions, fileQuestions, bankSearch, bankSubjectFilter]);

  const handleAddPickedFromBank = async () => {
    if (!activeFile || bankPickedIds.length === 0) return;
    setAddingFromBank(true);
    try {
      const res = await api.addQuestionsToVaultFile(activeFile.id, bankPickedIds);
      if (res.file) {
        await syncVaultFileToFirestore(
          res.file,
          Array.isArray(res.question_ids) ? res.question_ids : undefined
        );
      }
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.exam,
          questionIds: Array.isArray(res.question_ids) ? res.question_ids : undefined,
        });
      }
      showNotice('success', `Added ${res.added_count || bankPickedIds.length} question(s) to "${activeFile.name}".`);
      setShowBankPicker(false);
      await Promise.all([openFileDetail(activeFile.id), loadVaultData()]);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to add selected questions.');
    } finally {
      setAddingFromBank(false);
    }
  };

  const getFolderDotClass = (color?: string) => {
    return FOLDER_COLORS.find((c) => c.id === color)?.dot || 'bg-indigo-500';
  };

  const activeFolderObj = folders.find((f) => f.id === selectedFolderId) || null;
  const isReorderingDisabled =
    Boolean(fileSearchTerm.trim()) || fileSubjectFilter !== 'all' || fileDiffFilter !== 'all';

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {/* Top Header */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
            Paper &amp; Question Arrangement
          </p>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center space-x-2.5 mt-1">
            <FolderOpen className="w-6 h-6 text-blue-600 shrink-0" />
            <span>PYQ &amp; Question Vault</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Every uploaded question set is saved in category folders as a separate file. Toggle student access anytime with one switch.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <button
            type="button"
            onClick={openCreateFolderModal}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
          >
            <FolderPlus className="w-4 h-4 text-blue-600 shrink-0" />
            <span>New Folder</span>
          </button>

          <button
            type="button"
            onClick={openCreateFileModal}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
          >
            <FilePlus className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>New File</span>
          </button>

          {onNavigateToUpload && (
            <button
              type="button"
              onClick={() =>
                onNavigateToUpload(
                  activeFile ? activeFile.folder_id : selectedFolderId !== 'all' ? selectedFolderId : undefined,
                  activeFile?.id
                )
              }
              className="col-span-2 sm:col-span-1 min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer shadow-sm whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>{activeFile ? 'Upload Into File' : 'Upload Question File'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between text-xs font-semibold ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center space-x-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Vault Summary Strip (unboxed tabular metrics) */}
      <div className="bg-[#0F172A] bg-arch-grid rounded-2xl border border-slate-800 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-white shadow-sm">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-slate-300">
          <span>
            <strong className="font-display text-white font-bold tabular-nums text-sm mr-1">{folders.length}</strong> Folders
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-white font-bold tabular-nums text-sm mr-1">{files.length}</strong> Question Files
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-emerald-400 font-bold tabular-nums text-sm mr-1">{totalLiveFiles}</strong> Live for Students
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-blue-400 font-bold tabular-nums text-sm mr-1">{totalVaultQuestions}</strong> Linked Questions
          </span>
        </div>
      </div>

      {/* Main Split Explorer OR Open File Arrangement View */}
      {activeFile ? (
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
          {/* Open File Header */}
          <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveFile(null);
                    setFileQuestions([]);
                    setSelectedQuestionIds([]);
                    setOrderDirty(false);
                  }}
                  className="inline-flex items-center space-x-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer mb-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to {activeFile.folder_name || 'Vault Folders'}</span>
                </button>

                <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900">{activeFile.name}</h2>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
                  <span className="font-semibold text-slate-800">{activeFile.folder_name || 'General Uploads'}</span>
                  {activeFile.pyq_year && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>Year {activeFile.pyq_year}</span>
                    </>
                  )}
                  {activeFile.shift && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>{activeFile.shift}</span>
                    </>
                  )}
                  <span className="text-slate-300">·</span>
                  <span>
                    <strong className="text-slate-900">{fileQuestions.length}</strong> Questions
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    {activeFile.duration_minutes} mins ({`+${activeFile.positive_marks} / -${activeFile.negative_marks}`})
                  </span>
                  {activeFile.original_filename && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        Source: {activeFile.original_filename}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto">
                <button
                  type="button"
                  disabled={togglingFileId === activeFile.id}
                  onClick={() => handleToggleStudentVisibility(activeFile)}
                  className={`col-span-2 sm:col-span-1 min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold flex items-center justify-center space-x-2 border transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeFile.is_published_to_students
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                      : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-300'
                  }`}
                >
                  {activeFile.is_published_to_students ? (
                    <>
                      <Eye className="w-4 h-4 shrink-0" />
                      <span>Live to Students</span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Show to Students</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => openEditFileModal(activeFile)}
                  className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>Test Settings</span>
                </button>

                <button
                  type="button"
                  onClick={openBankPickerModal}
                  className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Add from Bank</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleExportFileCSV(activeFile)}
                  className="col-span-2 sm:col-span-1 min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* Arrangement Controls Bar */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-3 border-t border-slate-200">
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 flex-1">
                <div className="relative w-full sm:flex-1 sm:min-w-[200px] sm:max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={fileSearchTerm}
                    onChange={(e) => setFileSearchTerm(e.target.value)}
                    placeholder="Search inside this file..."
                    className="w-full min-h-[44px] pl-8 pr-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 sm:flex gap-2">
                  <select
                    value={fileSubjectFilter}
                    onChange={(e) => setFileSubjectFilter(e.target.value)}
                    className="w-full sm:w-auto min-h-[44px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold text-slate-700"
                  >
                    <option value="all">All Subjects</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={fileDiffFilter}
                    onChange={(e) => setFileDiffFilter(e.target.value)}
                    className="w-full sm:w-auto min-h-[44px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold text-slate-700"
                  >
                    <option value="all">All Difficulty</option>
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {orderDirty && (
                  <button
                    type="button"
                    disabled={savingOrder}
                    onClick={handleSaveQuestionOrder}
                    className="min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl flex items-center space-x-1.5 cursor-pointer shadow-xs whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5 shrink-0" />
                    <span>{savingOrder ? 'Saving...' : 'Save Order'}</span>
                  </button>
                )}

                {selectedQuestionIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTransferMode('move');
                        setTargetTransferFileId('');
                      }}
                      className="min-h-[44px] px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold rounded-xl flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <FolderInput className="w-3.5 h-3.5 shrink-0" />
                      <span>Move ({selectedQuestionIds.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTransferMode('copy');
                        setTargetTransferFileId('');
                      }}
                      className="min-h-[44px] px-3.5 py-2 bg-blue-50 hover:bg-blue-100 border border-blue-300 text-blue-900 text-xs font-bold rounded-xl flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Copy className="w-3.5 h-3.5 shrink-0" />
                      <span>Copy ({selectedQuestionIds.length})</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* File Questions List */}
          <div className="p-4 sm:p-5">
            {loadingFileDetail ? (
              <div className="py-12 text-center text-xs text-slate-500">
                <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-600 mb-2"></div>
                <p>Loading questions in this file...</p>
              </div>
            ) : filteredFileQuestions.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <FileText className="w-10 h-10 text-slate-300 mx-auto" />
                <div className="text-sm font-bold text-slate-800">
                  {fileQuestions.length === 0 ? 'No Questions in This File Yet' : 'No Questions Match Current Filter'}
                </div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Upload a CSV/Excel/PDF paper into this file or pick existing questions from the Question Bank.
                </p>
                <div className="flex flex-wrap justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={openBankPickerModal}
                    className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl cursor-pointer"
                  >
                    + Add from Question Bank
                  </button>
                  {onNavigateToUpload && (
                    <button
                      type="button"
                      onClick={() => onNavigateToUpload(activeFile.folder_id, activeFile.id)}
                      className="min-h-[40px] px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl cursor-pointer"
                    >
                      Upload Questions Here
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-500 pb-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedQuestionIds.length === filteredFileQuestions.length) {
                        setSelectedQuestionIds([]);
                      } else {
                        setSelectedQuestionIds(filteredFileQuestions.map((q) => q.id));
                      }
                    }}
                    className="inline-flex items-center space-x-1.5 font-semibold text-slate-700 hover:text-indigo-700 cursor-pointer py-1"
                  >
                    {selectedQuestionIds.length === filteredFileQuestions.length ? (
                      <CheckSquare className="w-4 h-4 text-indigo-600" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-400" />
                    )}
                    <span>
                      Select All Visible ({filteredFileQuestions.length})
                    </span>
                  </button>

                  {isReorderingDisabled && (
                    <span className="text-[11px] text-amber-700">
                      Clear search/filters to reorder question sequence
                    </span>
                  )}
                </div>

                {filteredFileQuestions.map((q, idx) => {
                  const isChecked = selectedQuestionIds.includes(q.id);
                  return (
                    <div
                      key={q.id}
                      className={`p-3.5 rounded-xl border transition flex items-start gap-3 ${
                        isChecked ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedQuestionIds((prev) =>
                            prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                          )
                        }
                        className="mt-0.5 text-slate-500 hover:text-blue-600 cursor-pointer shrink-0"
                        aria-label="Select question"
                      >
                        {isChecked ? (
                          <CheckSquare className="w-4 h-4 text-blue-600" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400" />
                        )}
                      </button>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 font-semibold">
                            <span className="font-mono font-bold text-blue-700 tabular-nums">Q{idx + 1}</span>
                            {q.question_id_code && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className="font-mono">{q.question_id_code}</span>
                              </>
                            )}
                            <span className="text-slate-300">·</span>
                            <span className="text-slate-700">{q.subject_name || 'General'}</span>
                            <span className="text-slate-300">·</span>
                            <span className="capitalize">{q.difficulty}</span>
                            <span className="text-slate-300">·</span>
                            <span className="text-emerald-700 font-bold">Ans: {q.correct_answer || 'A'}</span>
                          </div>

                          <div className="flex items-center space-x-1">
                            <button
                              type="button"
                              disabled={isReorderingDisabled || idx === 0}
                              onClick={() => moveQuestionInOrder(q.id, 'up')}
                              className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 disabled:opacity-30 cursor-pointer"
                              title="Move Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isReorderingDisabled || idx === filteredFileQuestions.length - 1}
                              onClick={() => moveQuestionInOrder(q.id, 'down')}
                              className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 disabled:opacity-30 cursor-pointer"
                              title="Move Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveSingleQuestion(q.id)}
                              className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                              title="Remove from this file (keeps in Question Bank)"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <p className="text-xs font-semibold text-slate-900 leading-relaxed">
                          {q.question_en}
                        </p>
                        {q.question_hi && q.question_hi !== q.question_en && (
                          <p className="text-xs text-slate-600 leading-relaxed">{q.question_hi}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Folder Rail */}
          <aside className="lg:col-span-3 bg-white rounded-2xl border border-slate-200/90 p-3.5 space-y-2.5 shadow-2xs">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
                Category Folders
              </span>
              <button
                type="button"
                onClick={openCreateFolderModal}
                className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer flex items-center space-x-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:block gap-1.5 lg:space-y-1">
              <button
                type="button"
                onClick={() => setSelectedFolderId('all')}
                className={`sm:col-span-2 w-full min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                  selectedFolderId === 'all'
                    ? 'bg-[#0F172A] text-white shadow-xs'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center space-x-2 truncate">
                  <FolderOpen className="w-4 h-4 shrink-0" />
                  <span>All Folders</span>
                </span>
                <span className="font-mono text-[11px] tabular-nums opacity-80">{files.length}</span>
              </button>

              {(() => {
                const topFolders = folders.filter((f) => !f.parent_id);
                const childrenMap = new Map<string, QuestionFolder[]>();
                folders.forEach((f) => {
                  if (f.parent_id) {
                    const arr = childrenMap.get(f.parent_id) || [];
                    arr.push(f);
                    childrenMap.set(f.parent_id, arr);
                  }
                });

                const renderFolderRow = (folder: QuestionFolder, isChild = false) => {
                  const isSelected = selectedFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      className={`group rounded-xl flex items-center justify-between transition ${
                        isChild ? 'lg:ml-3.5' : ''
                      } ${
                        isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-slate-50 border border-slate-100 lg:border-transparent'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedFolderId(folder.id)}
                        className="flex-1 min-w-0 min-h-[44px] px-3 py-2 text-left text-xs font-semibold flex items-center justify-between cursor-pointer"
                      >
                        <span className="flex items-center space-x-2 min-w-0">
                          <span className={`${isChild ? 'w-1.5 h-1.5 rounded-full' : 'w-2 h-2 rounded-sm'} shrink-0 ${getFolderDotClass(folder.color)}`} />
                          <span className={`truncate ${isSelected ? 'text-blue-950 font-bold' : isChild ? 'text-slate-700' : 'text-slate-900 font-bold'}`}>
                            {folder.name}
                          </span>
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 ml-2 shrink-0">
                          {folder.file_count ?? 0}
                        </span>
                      </button>

                      <div className="flex items-center pr-1 opacity-80 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => openEditFolderModal(folder)}
                          className="p-2 min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-blue-600 rounded-lg cursor-pointer"
                          title="Rename Folder"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        {folder.id !== 'fld_general' && (
                          <button
                            type="button"
                            onClick={() => setFolderToDelete(folder)}
                            className="p-2 min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                            title="Delete Folder"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                };

                return topFolders.map((cat) => (
                  <React.Fragment key={cat.id}>
                    {renderFolderRow(cat, false)}
                    {(childrenMap.get(cat.id) || []).map((child) => renderFolderRow(child, true))}
                  </React.Fragment>
                ));
              })()}
            </div>
          </aside>

          {/* Right Files Explorer */}
          <div className="lg:col-span-9 space-y-4">
            {/* Search & Filter Toolbar */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-2xs">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search files by title, exam (e.g. SSC CGL), filename, or year..."
                  className="w-full min-h-[44px] pl-9 pr-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-1 sm:flex-none bg-slate-100 p-1 rounded-xl border border-slate-200">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'published', label: 'Live' },
                      { id: 'hidden', label: 'Hidden' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setVisibilityFilter(tab.id)}
                      className={`flex-1 sm:flex-none min-h-[44px] sm:min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                        visibilityFilter === tab.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {availableYears.length > 0 && (
                  <select
                    value={yearFilter}
                    onChange={(e) => setYearFilter(e.target.value)}
                    className="w-full sm:w-auto min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold text-slate-700 bg-white"
                  >
                    <option value="all">All Years</option>
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {activeFolderObj && (
              <div className="flex items-center justify-between px-1 text-xs text-slate-600">
                <span>
                  Viewing folder <strong className="text-slate-900">{activeFolderObj.name}</strong>
                  {activeFolderObj.description ? ` — ${activeFolderObj.description}` : ''}
                </span>
                <span>{filteredFiles.length} file(s)</span>
              </div>
            )}

            {/* Files Grid */}
            {loading ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs text-slate-500">
                <div className="inline-block animate-spin rounded-full h-7 w-7 border-b-2 border-indigo-600 mb-2"></div>
                <p>Loading folders & question files...</p>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
                <Folder className="w-12 h-12 text-slate-300 mx-auto" />
                <h3 className="text-base font-bold text-slate-900">
                  {files.length === 0 ? 'No Question Files Saved Yet' : 'No Files Match This Filter'}
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  When you upload any CSV, Excel, PDF, or text question set, it automatically creates a separate file inside its category folder (e.g. SSC, Railway).
                </p>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={openCreateFileModal}
                    className="min-h-[40px] px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold rounded-xl cursor-pointer"
                  >
                    + Create Empty File
                  </button>
                  {onNavigateToUpload && (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigateToUpload(selectedFolderId !== 'all' ? selectedFolderId : undefined)
                      }
                      className="min-h-[40px] px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl cursor-pointer"
                    >
                      Upload First Question File
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredFiles.map((file) => {
                  const isLive = Boolean(file.is_published_to_students);
                  const isBusy = togglingFileId === file.id;
                  const subjectLine = (file.subject_summary || [])
                    .slice(0, 4)
                    .map((s) => `${s.name} (${s.count})`)
                    .join(' · ');

                  return (
                    <div
                      key={file.id}
                      className="bg-white rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:shadow-md transition shadow-2xs flex flex-col justify-between overflow-hidden"
                    >
                      <div className="p-4 sm:p-5 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              <span className="text-blue-600">
                                {file.parent_folder_name ? `${file.parent_folder_name} › ` : ''}
                                {file.folder_name || 'General Uploads'}
                              </span>
                              {file.pyq_year && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span className="tabular-nums">{file.pyq_year}</span>
                                </>
                              )}
                              {file.exam_date && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span className="tabular-nums">{file.exam_date}</span>
                                </>
                              )}
                              {file.tier && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span>{file.tier}</span>
                                </>
                              )}
                              {file.shift && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span>{file.shift}</span>
                                </>
                              )}
                              <span className="text-slate-300">·</span>
                              <span className={isLive ? 'text-emerald-700' : 'text-slate-500'}>
                                {isLive ? 'Live for Students' : 'Hidden'}
                              </span>
                            </div>

                            <h3
                              onClick={() => openFileDetail(file.id)}
                              className="font-display text-base font-bold text-slate-900 hover:text-blue-600 cursor-pointer leading-snug line-clamp-2 transition-colors"
                            >
                              {file.name}
                            </h3>
                          </div>

                          {/* One-Click Show to Students Toggle */}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleStudentVisibility(file)}
                            className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 border transition shrink-0 cursor-pointer whitespace-nowrap ${
                              isLive
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                                : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                            title={
                              isLive
                                ? 'Visible in Student Portal PYQ Tests. Click to hide.'
                                : 'Hidden from students. Click to make live as a PYQ Test.'
                            }
                          >
                            {isBusy ? (
                              <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : isLive ? (
                              <Eye className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{isLive ? 'Live' : 'Show Students'}</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 tabular-nums">
                          <span>
                            <strong className="text-slate-900">{file.question_count || 0}</strong> Questions
                          </span>
                          <span className="text-slate-300">·</span>
                          <span>{file.duration_minutes} mins</span>
                          <span className="text-slate-300">·</span>
                          <span>
                            +{file.positive_marks} / -{file.negative_marks}
                          </span>
                          {file.language_mode && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="capitalize">{file.language_mode}</span>
                            </>
                          )}
                        </div>

                        {subjectLine && (
                          <p className="text-[11px] text-slate-500 line-clamp-1">{subjectLine}</p>
                        )}

                        {file.original_filename && (
                          <p className="text-[11px] font-mono text-slate-400 truncate">
                            File: {file.original_filename}
                          </p>
                        )}
                      </div>

                      <div className="px-4 py-3 bg-slate-50/70 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => openFileDetail(file.id)}
                          className="min-h-[44px] px-3.5 py-2 bg-[#0F172A] hover:bg-blue-600 text-white text-xs font-semibold rounded-xl transition cursor-pointer flex-1 sm:flex-none text-center whitespace-nowrap"
                        >
                          Open &amp; Arrange
                        </button>

                        <div className="flex items-center space-x-1">
                          <button
                            type="button"
                            onClick={() => openEditFileModal(file)}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition cursor-pointer"
                            title="Edit Folder, Name & Test Settings"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicateFile(file)}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition cursor-pointer"
                            title="Duplicate File"
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportFileCSV(file)}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg transition cursor-pointer"
                            title="Download CSV Backup"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteOrphanQuestions(false);
                              setFileToDelete(file);
                            }}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                            title="Delete File"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE / RENAME FOLDER MODAL */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[92dvh] overflow-y-auto border border-slate-200 shadow-2xl">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-extrabold text-sm text-slate-900">
                {editingFolder ? `Edit Folder: ${editingFolder.name}` : 'Create New Category Folder'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveFolder} className="p-4 sm:p-5 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Folder Name *</label>
                <input
                  type="text"
                  required
                  value={folderNameInput}
                  onChange={(e) => setFolderNameInput(e.target.value)}
                  placeholder="e.g. SSC, Railway RRB, Bihar Police"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Description (Optional)</label>
                <input
                  type="text"
                  value={folderDescInput}
                  onChange={(e) => setFolderDescInput(e.target.value)}
                  placeholder="Short note about papers stored here"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1.5">Folder Accent</label>
                <div className="flex flex-wrap gap-2">
                  {FOLDER_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setFolderColorInput(c.id)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center space-x-1.5 cursor-pointer ${
                        folderColorInput === c.id
                          ? 'border-slate-900 bg-slate-100 text-slate-900'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-sm ${c.dot}`} />
                      <span>{c.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFolderModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingFolder}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingFolder ? 'Saving...' : editingFolder ? 'Save Folder' : 'Create Folder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE / EDIT FILE & TEST SETTINGS MODAL */}
      {showFileModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[92dvh] overflow-y-auto border border-slate-200 shadow-2xl">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <h3 className="font-extrabold text-sm text-slate-900">
                {editingFile ? 'File Details & Student Test Settings' : 'Create New Question File'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFileModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveFileModal} className="p-4 sm:p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    File / Test Display Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={fileNameInput}
                    onChange={(e) => setFileNameInput(e.target.value)}
                    placeholder="e.g. SSC CGL Tier-1 2021 Paper #1"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Category Folder</label>
                  <select
                    value={fileFolderInput}
                    onChange={(e) => setFileFolderInput(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
                  >
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">PYQ Year (Optional)</label>
                  <input
                    type="text"
                    value={fileYearInput}
                    onChange={(e) => setFileYearInput(e.target.value)}
                    placeholder="e.g. 2021"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Exam Name / Tag</label>
                  <input
                    type="text"
                    value={fileExamNameInput}
                    onChange={(e) => setFileExamNameInput(e.target.value)}
                    placeholder="e.g. SSC CGL"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Shift / Tier (Optional)</label>
                  <input
                    type="text"
                    value={fileShiftInput}
                    onChange={(e) => setFileShiftInput(e.target.value)}
                    placeholder="e.g. Tier-1 Shift 1"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Test Duration (Mins)</label>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={fileDurationInput}
                    onChange={(e) => setFileDurationInput(Number(e.target.value) || 60)}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Marks (+ / -)</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.25"
                      min={0.5}
                      value={filePosMarksInput}
                      onChange={(e) => setFilePosMarksInput(Number(e.target.value) || 1)}
                      placeholder="+Marks"
                      className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                    />
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={fileNegMarksInput}
                      onChange={(e) => setFileNegMarksInput(Number(e.target.value) || 0)}
                      placeholder="-Neg"
                      className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">Language Mode</label>
                  <select
                    value={fileLangInput}
                    onChange={(e) => setFileLangInput(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
                  >
                    <option value="bilingual">Bilingual (English + Hindi)</option>
                    <option value="en">English Only</option>
                    <option value="hi">Hindi Only</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">Description</label>
                  <textarea
                    rows={2}
                    value={fileDescInput}
                    onChange={(e) => setFileDescInput(e.target.value)}
                    placeholder="Instructions or notes shown to students when this file is live"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFileModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingFile}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingFile ? 'Saving...' : editingFile ? 'Save Settings' : 'Create File'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MOVE / COPY QUESTIONS MODAL */}
      {transferMode && activeFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-sm text-slate-900">
                {transferMode === 'move' ? 'Move' : 'Copy'} {selectedQuestionIds.length} Question(s)
              </h3>
              <button
                type="button"
                onClick={() => setTransferMode(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1">
                Destination Question File
              </label>
              <select
                value={targetTransferFileId}
                onChange={(e) => setTargetTransferFileId(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
              >
                <option value="">-- Select destination file --</option>
                {files
                  .filter((f) => f.id !== activeFile.id)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.folder_name || 'General'} / {f.name} ({f.question_count || 0} Qs)
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTransferMode(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!targetTransferFileId || transferring}
                onClick={handleTransferQuestions}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {transferring ? 'Processing...' : transferMode === 'move' ? 'Move Questions' : 'Copy Questions'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD FROM QUESTION BANK MODAL */}
      {showBankPicker && activeFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90dvh] border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-extrabold text-sm text-slate-900 truncate">
                  Add Questions from Bank into "{activeFile.name}"
                </h3>
                <p className="text-xs text-slate-500">
                  Selected: <strong>{bankPickedIds.length}</strong> question(s)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBankPicker(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer shrink-0 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 border-b border-slate-100 flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={bankSearch}
                  onChange={(e) => setBankSearch(e.target.value)}
                  placeholder="Search bank by question text, code, SSC, year..."
                  className="w-full min-h-[44px] pl-8 pr-3 py-1.5 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>
              <select
                value={bankSubjectFilter}
                onChange={(e) => setBankSubjectFilter(e.target.value)}
                className="w-full sm:w-auto min-h-[44px] px-3 py-1.5 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
              >
                <option value="all">All Subjects</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {loadingBank ? (
                <div className="py-10 text-center text-xs text-slate-500">Loading Question Bank...</div>
              ) : filteredBankQuestions.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No additional questions match your search.
                </div>
              ) : (
                filteredBankQuestions.slice(0, 100).map((q) => {
                  const picked = bankPickedIds.includes(q.id);
                  return (
                    <div
                      key={q.id}
                      onClick={() =>
                        setBankPickedIds((prev) =>
                          prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                        )
                      }
                      className={`p-3 rounded-xl border cursor-pointer flex items-start gap-2.5 transition ${
                        picked ? 'border-indigo-400 bg-indigo-50/50' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {picked ? (
                        <CheckSquare className="w-4 h-4 text-indigo-600 mt-0.5 shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold text-slate-500 flex flex-wrap gap-x-2">
                          <span>{q.subject_name || 'General'}</span>
                          {q.exam_category && (
                            <>
                              <span>·</span>
                              <span>{q.exam_category}</span>
                            </>
                          )}
                          {q.pyq_year && (
                            <>
                              <span>·</span>
                              <span>{q.pyq_year}</span>
                            </>
                          )}
                        </div>
                        <p className="text-xs font-semibold text-slate-900 mt-0.5 line-clamp-2">
                          {q.question_en}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="p-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 pb-safe">
              <span className="text-xs text-slate-500">
                Showing up to {Math.min(100, filteredBankQuestions.length)} of {filteredBankQuestions.length} available
              </span>
              <div className="flex gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => setShowBankPicker(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={bankPickedIds.length === 0 || addingFromBank}
                  onClick={handleAddPickedFromBank}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {addingFromBank ? 'Adding...' : `Add ${bankPickedIds.length} Question(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DELETE FOLDER CONFIRMATION */}
      {folderToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-4 sm:p-5 space-y-4">
            <h3 className="font-extrabold text-sm text-slate-900">Delete Folder "{folderToDelete.name}"?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              No question files or questions will be lost. All files inside this folder will be moved automatically to <strong>General Uploads</strong>.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFolderToDelete(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteFolder}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Delete Folder
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE FILE CONFIRMATION */}
      {fileToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-4 sm:p-5 space-y-4">
            <h3 className="font-extrabold text-sm text-slate-900">Delete Question File "{fileToDelete.name}"?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the file from your Vault and unpublishes any linked Student PYQ Test.
            </p>

            <label className="flex items-start space-x-2.5 text-xs text-slate-700 bg-slate-50 p-3.5 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteOrphanQuestions}
                onChange={(e) => setDeleteOrphanQuestions(e.target.checked)}
                className="w-5 h-5 mt-0.5 rounded text-rose-600 shrink-0"
              />
              <span>
                Also delete questions from Question Bank if they are not used in any other file or exam
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFileToDelete(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteFile}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Delete File
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
